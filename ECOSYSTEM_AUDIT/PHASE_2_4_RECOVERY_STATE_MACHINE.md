# LE-SOFT ECOSYSTEM — PHASE 2.4 DISASTER RECOVERY & FAILOVER STATE MACHINE RUNBOOK

**Document Version:** 1.0.0  
**Audit Date:** November 4, 2026  
**Audience:** Database Administrators, Site Reliability Engineers, DevOps Leads  
**Target Architecture:** TrueNAS On-Premises Master & Supabase Cloud Fallback  
**Reference Code:** `LE-SOFT/scripts/nas-pull-replication-worker.cjs`  

---

## 1. Overview & Architectural Principles

The Leading Edge software ecosystem operates under a **Strict Single-Writer Authority Model**. TrueNAS PostgreSQL is the authoritative primary master during normal business operations. In the event of a TrueNAS hardware, network, or power outage, write operations temporarily fall back to Supabase Cloud under an explicit cluster lease.

To prevent split-brain data corruption, lost updates, or duplicate key collisions, promotion and recovery are governed by a **7-Stage Finite State Machine (FSM)**. Promotion must never occur automatically on TrueNAS startup; it requires verified reconciliation of all buffered failover records.

---

## 2. The 7-Stage Disaster Recovery Lifecycle

```mermaid
stateDiagram-v2
    [*] --> NORMAL_PRIMARY: Initial Normal State
    NORMAL_PRIMARY --> FAILOVER_ACTIVE: TrueNAS Outage Detected (Lease Granted to Supabase)
    FAILOVER_ACTIVE --> RECOVERY_FENCED: TrueNAS Boots Online (Fenced Awaiting Drain)
    RECOVERY_FENCED --> RECOVERY_DRAINING: Replication Worker Starts Drain (Topological Order)
    RECOVERY_DRAINING --> RECOVERY_VERIFIED: All Records Applied / Quarantined (0 Staged Remain)
    RECOVERY_VERIFIED --> PRIMARY_PROMOTION: Administrator Promotes TrueNAS (Epoch Increments)
    PRIMARY_PROMOTION --> NORMAL_PRIMARY: System Returns to Steady State
    RECOVERY_DRAINING --> RECOVERY_FENCED: Abort / Quarantine Triage Required
```

### Stage Summary

| Stage | Active Primary | TrueNAS Status | Supabase Status | Permitted Writers |
| :--- | :--- | :--- | :--- | :--- |
| **1. NORMAL_PRIMARY** | `truenas` | `NORMAL_PRIMARY` | `NORMAL_PRIMARY` | TrueNAS: `nas_authenticated`, `nas_replicator`<br>Supabase: `nas_replicator` only |
| **2. FAILOVER_ACTIVE** | `supabase` | Offline / Partitioned | `FAILOVER_ACTIVE` | Supabase: `service_role` (via Gateway lease)<br>TrueNAS: Fenced |
| **3. RECOVERY_FENCED** | `truenas` | `RECOVERY_FENCED` | `RECOVERY_FENCED` (Frozen) | TrueNAS: Fenced for staff<br>Supabase: Fenced (Lease frozen) |
| **4. RECOVERY_DRAINING**| `truenas` | `RECOVERY_DRAINING` | `RECOVERY_FENCED` | TrueNAS: `nas_replicator` only<br>Supabase: Fenced |
| **5. RECOVERY_VERIFIED**| `truenas` | `RECOVERY_VERIFIED` | `RECOVERY_FENCED` | None (Zero staged records confirmed) |
| **6. PRIMARY_PROMOTION**| `truenas` | `NORMAL_PRIMARY` | `NORMAL_PRIMARY` | TrueNAS: Open for staff<br>Supabase: Fenced |
| **7. NORMAL_PRIMARY** | `truenas` | `NORMAL_PRIMARY` | `NORMAL_PRIMARY` | Full steady-state operations |

---

## 3. Step-by-Step Operator Runbook

### Stage 1: Steady State (`NORMAL_PRIMARY`)
During normal operations, TrueNAS executes all business transactions.
```sql
-- Status on both TrueNAS and Supabase:
SELECT active_primary, cluster_status, failover_epoch 
FROM public.cluster_failover_leases WHERE id = 'active_lease';
-- Returns: 'truenas', 'NORMAL_PRIMARY', epoch N
```

---

### Stage 2: Failover Activation (`FAILOVER_ACTIVE`)
Triggered when TrueNAS encounters a verified persistent outage (> 60 seconds).
The cluster orchestrator authorizes Supabase Cloud:
```sql
-- Execute on Supabase Cloud (via Supabase SQL Editor or Orchestrator):
UPDATE public.cluster_failover_leases
SET active_primary = 'supabase',
    cluster_status = 'FAILOVER_ACTIVE',
    failover_epoch = failover_epoch + 1,
    lease_holder = 'supabase_cloud_gateway',
    lease_expires_at = NOW() + INTERVAL '30 minutes',
    reason = 'TrueNAS primary unreachable; failover lease granted'
WHERE id = 'active_lease';
```
*Note:* The gateway requires heartbeats every 5 minutes to renew `lease_expires_at`. If TrueNAS comes online while partitioned, the TrueNAS writer fence rejects local writes because `cluster_status != 'NORMAL_PRIMARY'`.

---

### Stage 3: TrueNAS Boots Online (`RECOVERY_FENCED`)
When TrueNAS power or connectivity is restored, TrueNAS boots into `RECOVERY_FENCED`:
```sql
-- Execute on TrueNAS PostgreSQL:
UPDATE public.cluster_failover_leases
SET active_primary = 'truenas',
    cluster_status = 'RECOVERY_FENCED',
    reason = 'TrueNAS online; fenced awaiting failover recovery drain'
WHERE id = 'active_lease';

-- Simultaneously freeze Supabase lease to prevent new cloud writes during drain:
-- Execute on Supabase Cloud:
UPDATE public.cluster_failover_leases
SET cluster_status = 'RECOVERY_FENCED',
    lease_expires_at = NOW() - INTERVAL '1 second',
    reason = 'Supabase failover lease frozen for recovery drain'
WHERE id = 'active_lease';
```
*Result:* Both databases now reject ordinary client writes. No concurrent updates can occur while records are being reconciled.

---

### Stage 4: Replication Drain Execution (`RECOVERY_DRAINING`)
Operator transitions TrueNAS to `RECOVERY_DRAINING` and launches the recovery worker:
```sql
-- Execute on TrueNAS PostgreSQL:
UPDATE public.cluster_failover_leases
SET cluster_status = 'RECOVERY_DRAINING',
    reason = 'Failover recovery worker actively draining staged records'
WHERE id = 'active_lease';
```

Launch the replication drain worker on the TrueNAS host:
```bash
node scripts/nas-pull-replication-worker.cjs --drain-failover --epoch=<CURRENT_EPOCH>
```

**Worker Processing Rules:**
1. **Topological Order:** `make_product_categories` -> `make_products` -> `make_product_specifications` -> `make_costing_requests` -> `make_orders` -> `make_order_items` -> `make_order_parts` -> `make_order_updates` -> `make_order_payments`.
2. **Strict Validation:** Rejects unapproved entity types (e.g. `users`, auth secrets) and invalid UUIDs.
3. **Conflict Detection:** Compares timestamps. If a target record on TrueNAS has a newer `updated_at` than the failover record, the failover record is **quarantined** with a descriptive reason, preserving local truth.
4. **Natural Key ID Mapping:** Preserves local auto-increment IDs; maps Supabase IDs via `nas_replication_id_map`.

---

### Stage 5: Drain Verification (`RECOVERY_VERIFIED`)
The worker verifies that zero staged records remain:
```sql
-- Query Supabase Cloud:
SELECT count(*) 
FROM public.failover_recovery_records 
WHERE failover_epoch = <CURRENT_EPOCH> AND recovery_status = 'staged';
-- Must return 0
```

Once confirmed, update TrueNAS status:
```sql
-- Execute on TrueNAS PostgreSQL:
UPDATE public.cluster_failover_leases
SET cluster_status = 'RECOVERY_VERIFIED',
    reason = 'All staged failover records reconciled and verified'
WHERE id = 'active_lease';
```

---

### Stage 6: Authoritative Promotion (`PRIMARY_PROMOTION`)
With zero staged records remaining, the administrator formally promotes TrueNAS to active master and advances the cluster epoch:
```sql
-- 1. Promote TrueNAS:
UPDATE public.cluster_failover_leases
SET active_primary = 'truenas',
    cluster_status = 'NORMAL_PRIMARY',
    failover_epoch = failover_epoch + 1,
    lease_holder = 'truenas_cluster_master',
    lease_expires_at = NULL,
    reason = 'TrueNAS promoted to active primary master following verified drain'
WHERE id = 'active_lease';

-- 2. Mirror lease state to Supabase Cloud:
UPDATE public.cluster_failover_leases
SET active_primary = 'truenas',
    cluster_status = 'NORMAL_PRIMARY',
    failover_epoch = failover_epoch + 1,
    lease_holder = 'truenas_cluster_master',
    lease_expires_at = NULL,
    reason = 'TrueNAS promoted to active primary master following verified drain'
WHERE id = 'active_lease';
```

---

### Stage 7: Return to Normal Operations (`NORMAL_PRIMARY`)
1. Local desktop clients (`LE-SOFT`) resume direct TCP/REST communication with TrueNAS.
2. Supabase Cloud single-writer fence reactivates, rejecting any spurious cloud mutations.
3. Asynchronous pull worker resumes regular periodic polling (15s cycle) from TrueNAS.

---

## 4. Emergency Procedures & Triage

### 4.1 Quarantined Record Resolution
If records were quarantined during drain (`recovery_status = 'quarantined'`), inspect the quarantine ledger:
```sql
SELECT operation_id, entity_type, natural_key, quarantine_reason, created_at 
FROM public.failover_recovery_records 
WHERE recovery_status = 'quarantined'
ORDER BY created_at DESC;
```
- **If malicious / invalid:** Leave quarantined.
- **If legitimate business conflict:** SRE manual reconciliation via `scripts/proposed_production_recovery.sql`.

### 4.2 Emergency Drain Abort
If an unrecoverable failure occurs during drain:
```sql
UPDATE public.cluster_failover_leases
SET cluster_status = 'RECOVERY_FENCED',
    reason = 'EMERGENCY_ABORT: Manual operator investigation required'
WHERE id = 'active_lease';
```
Client writes remain fenced until human intervention is complete.

