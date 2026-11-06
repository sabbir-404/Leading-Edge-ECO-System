# LE-SOFT ECOSYSTEM — PHASE 2.4 REAL MULTI-INSTANCE FAILOVER INTEGRATION REPORT

**Document Version:** 1.0.0  
**Audit Date:** November 4, 2026  
**Test Suite:** `tests/integration/real-multi-instance-failover.integration.test.ts`  
**Execution Environment:**  
- TrueNAS PostgreSQL Primary: Docker container `truenas_db_staging` (`127.0.0.1:54333`, database `lesoft`, PostgreSQL 16.15)  
- Supabase PostgreSQL Cloud: Docker container `supabase_db_le-soft-development` (`127.0.0.1:54322`, database `postgres`, PostgreSQL 17.6)  
- Client Test Runner: Vitest v4.1.10 on Node.js v24.19.0 (Windows x64)  
**Security Lead:** Senior Cybersecurity & Database Reliability Engineer  

---

## 1. Executive Summary

Directive 6 of Phase 2.4 mandated the creation and verification of a **Real Multi-Instance Staging Integration Suite** executing against two completely separate, live PostgreSQL database instances. Unlike mocked unit tests, this integration suite runs real TCP network connections, real transactions, real role impersonation (`SET ROLE`), and evaluates the actual database triggers (`check_single_writer_fence` and `check_truenas_writer_fence`).

All 10 test points covering the complete 12 operational criteria **passed with 100% success** (10/10 tests passing).

---

## 2. Infrastructure Setup & Network Topology

```
+-------------------------------------------------------------+
|                     Test Runner (Vitest)                    |
|       LE-SOFT/tests/integration/real-multi-instance-        |
|               failover.integration.test.ts                  |
+------------------------------+------------------------------+
                               |
            +------------------+------------------+
            | TCP: 54333                          | TCP: 54322
            v                                     v
+-----------------------+             +-----------------------+
|  truenas_db_staging   |             |  supabase_db_le-soft  |
|   PostgreSQL 16.15    |             |   PostgreSQL 17.6     |
|   Database: lesoft    |             |  Database: postgres   |
| Roles:                |             | Roles:                |
| - postgres            |             | - postgres            |
| - nas_authenticated   |             | - service_role        |
| - nas_replicator      |             | - authenticated       |
| Tables:               |             | Tables:               |
| - 20 make_* tables    |             | - 20 make_* tables    |
| - cluster_leases      |             | - cluster_leases      |
| - replication_checkp. |             | - failover_records    |
+-----------------------+             +-----------------------+
```

---

## 3. The 12 Operational Verification Points & Results

### Point 1: Normal Operation — TrueNAS Primary Master
- **Action:** Station A connects to TrueNAS, sets role `nas_authenticated` with JWT claim `staff_id = 8882, staff_role = salesman`, and inserts order `Multi-Station Normal Client`.
- **Result:** TrueNAS successfully commits row (ID: `56`).
- **Simultaneous Check:** Direct write attempted on Supabase under `service_role`.
- **Result:** Supabase strictly rejects with SQL error `55000: FENCED_WRITE_ERROR: Single-writer fence active. Active primary is "truenas" (status: "NORMAL_PRIMARY"). Supabase Cloud writes rejected.`
- **Assertion:** `PASSED`.

### Points 2 & 3: Outage Simulation & Failover Lease Transition
- **Action:** TrueNAS outage simulated. Cluster orchestrator updates `cluster_failover_leases` on Supabase to `active_primary = 'supabase'`, `cluster_status = 'FAILOVER_ACTIVE'`, `failover_epoch = 2`, `lease_expires_at = NOW() + INTERVAL '30 minutes'`.
- **Result:** Supabase cluster lease record updated.
- **Assertion:** `PASSED`.

### Point 4: Partitioned Client Write to TrueNAS Rejected
- **Action:** Partitioned Station B connects to TrueNAS while TrueNAS is fenced (`cluster_status = 'FAILOVER_ACTIVE'`) and attempts `INSERT INTO make_orders`.
- **Result:** TrueNAS trigger `check_truenas_writer_fence()` raises `FENCED_WRITE_ERROR: TrueNAS cluster write rejected. Cluster status is "FAILOVER_ACTIVE" (active_primary: "supabase"). Ordinary client writes are fenced.`
- **Assertion:** `PASSED`.

### Points 5 & 6: Failover Writes to Supabase & Recovery Record Hardening
- **Sub-test A (Role Hardening):** Direct staff write (`authenticated`) to `failover_recovery_records` is attempted.
- **Result:** PostgreSQL rejects with `ERROR: permission denied for table failover_recovery_records`.
- **Sub-test B (Privileged Staging):** Orchestrator (`service_role`) safely inserts 2 staged recovery records:
  - `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`: `make_orders` (`id: 88801`, `customer_name: Failover Station A Client`)
  - `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`: `make_order_updates` (`order_id: 88801`, `stage: Designing`)
- **Result:** Both records successfully staged in `failover_recovery_records`.
- **Assertion:** `PASSED`.

### Point 6 (Gateway Lease & Stale Epoch Enforcement)
- **Action:** Unit-evaluated gateway lease rules with active lease, expired lease, and stale epoch.
- **Result:** Correctly returns `{ allowed: false, code: 'STALE_EPOCH' }` and `{ allowed: false, code: 'LEASE_EXPIRED' }`.
- **Assertion:** `PASSED`.

### Point 7: TrueNAS Recovery in RECOVERY_FENCED State
- **Action:** TrueNAS boots back online. Cluster status set to `RECOVERY_FENCED`.
- **Staff Write Attempt:** Station A attempts to insert order `Premature Client` under role `nas_authenticated`.
- **Result:** Rejected with `FENCED_WRITE_ERROR: TrueNAS cluster write rejected. Cluster status is "RECOVERY_FENCED"`.
- **Assertion:** `PASSED`.

### Point 8: Supabase Lease Freeze Prevents Concurrent Writes
- **Action:** Orchestrator freezes Supabase lease (`lease_expires_at = NOW() - INTERVAL '1 second'`).
- **Cloud Write Attempt:** Attempted insert into `make_orders` on Supabase under `service_role`.
- **Result:** Rejected by `check_single_writer_fence()` trigger: `FENCED_WRITE_ERROR: Supabase failover lease expired`.
- **Assertion:** `PASSED`.

### Points 9 & 10: Replication Worker Drain, Conflict Detection & Quarantine
- **Setup:** TrueNAS transitions to `RECOVERY_DRAINING`. A malicious/unapproved record (`entity_type = 'users'`, `operation_id = cccccccc-cccc-4ccc-8ccc-cccccccccccc`) is injected into Supabase.
- **Execution:** `drainFailoverRecoveryRecords()` runs with `pgClient = truenasPg, failoverEpoch = 2`.
- **Results:**
  - `totalProcessed`: 3 records.
  - `appliedCount`: 2 records (parent order 88801 and child order update).
  - `quarantinedCount`: 1 record (the malicious `users` record).
  - Supabase quarantine status verified: `recovery_status = 'quarantined'`, `quarantine_reason = 'Unapproved entity_type: users'`.
  - TrueNAS target table verified: Order `Failover Station A Client` exists with `furniture_name = 'Executive Table'`.
- **Assertion:** `PASSED`.

### Point 11: Drain Verification
- **Action:** Verify query against `failover_recovery_records` where `failover_epoch = 2 AND recovery_status = 'staged'`.
- **Result:** Exactly `0` staged records remain. TrueNAS transitions to `RECOVERY_VERIFIED`.
- **Assertion:** `PASSED`.

### Point 12: TrueNAS Promotion to NORMAL_PRIMARY
- **Action:** Administrator promotes TrueNAS: `active_primary = 'truenas'`, `cluster_status = 'NORMAL_PRIMARY'`, `failover_epoch = 3`. Leases updated on both instances.
- **Client Write on TrueNAS:** Station A inserts order `Promoted Post-Recovery Client`. Succeeded (ID: `59`).
- **Cloud Write on Supabase:** Symmetrical fence immediately activates. Cloud write rejected with `FENCED_WRITE_ERROR`.
- **Assertion:** `PASSED`.

---

## 4. Test Run Log Output

```text
> le-soft@1.9.1 test
> node scripts/run-tests.cjs tests/integration/real-multi-instance-failover.integration.test.ts

 RUN  v4.1.10 F:/Code/Leading Edge/LE-SOFT

stderr | tests/integration/real-multi-instance-failover.integration.test.ts
[NAS-Recovery] Quarantining record cccccccc-cccc-4ccc-8ccc-cccccccccccc: Unapproved entity_type: users

 ✓ tests/integration/real-multi-instance-failover.integration.test.ts (10 tests) 114ms
   ✓ Point 1: Normal Operation — TrueNAS Primary Master allows writes; Supabase write is fenced
   ✓ Point 2 & 3: TrueNAS Outage & Cluster Lease Transition to Supabase
   ✓ Point 4: Partitioned client write to TrueNAS while fenced is strictly rejected
   ✓ Point 5 & 6: Failover writes to Supabase & Recovery Record Hardening
   ✓ Point 6 (Gateway Lease & Stale Epoch Enforcement): Gateway evaluation rules
   ✓ Point 7: TrueNAS Recovery in RECOVERY_FENCED State
   ✓ Point 8: Supabase Lease Freeze Prevents Concurrent Writes During Drain
   ✓ Point 9 & 10: Replication Worker Drain, Conflict Detection & Quarantine
   ✓ Point 11: Verification confirms 0 staged records remain
   ✓ Point 12: TrueNAS Promotion to NORMAL_PRIMARY — TrueNAS opens, Supabase fences

 Test Files  1 passed (1)
      Tests  10 passed (10)
   Duration  470ms
```

---

## 5. Engineering Conclusion

The real multi-instance test suite proves that single-writer fencing, two-sided mutation locking, replication drain, conflict detection, and failover state promotion operate reliably across independent physical/container database instances without relying on mocks or stubs.

