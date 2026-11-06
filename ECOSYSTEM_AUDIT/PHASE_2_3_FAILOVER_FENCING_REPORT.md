# LE-SOFT — PHASE 2.3: SINGLE-WRITER FAILOVER & GLOBAL FENCING REPORT

**Date:** November 4, 2026  
**Status:** Verification Complete & Fencing Enforced  
**Release Gate Verdict:** **STRICT NO-GO FOR PRODUCTION RELEASE** (Pre-Production Staging Complete; Zero Production Mutations)  

---

## 1. Executive Problem Summary

Prior to Phase 2.3, LE-SOFT employed an independent, per-client circuit breaker in `DatabaseFailoverEngine.ts` and `class-nas-db-client.php`. When an individual client experienced local network latency, TCP timeouts, or Cloudflare Tunnel hiccups (Error 1033 / 530), the client unilaterally tripped its internal breaker and promoted Supabase Cloud as its active write target.

This created a severe **split-brain risk**:
- Workstation A (experiencing local network degradation) would write mutations directly to Supabase Cloud.
- Workstation B and the WordPress Portal (healthy connectivity) would continue committing canonical transactions directly to TrueNAS PostgreSQL (`100.88.85.6`).
- This resulted in dual-primary divergence, uncoordinated sequence numbers, out-of-order parent-child foreign keys, and potential overwrite of business data upon recovery.

---

## 2. Global Fencing Architecture & Lease Protocol

To resolve this defect, Phase 2.3 introduces a **Globally Coordinated Single-Writer Lease Protocol**:

### 2.1 Authoritative Lease Authority (`cluster_failover_leases`)
A singleton cluster table `public.cluster_failover_leases` is maintained on both Supabase Cloud and TrueNAS PostgreSQL:
- `id`: Primary key (`'active_lease'`).
- `active_primary`: Explicit designation of authoritative writer (`'truenas'` or `'supabase'`). Default: `'truenas'`.
- `failover_epoch`: Monotonically increasing epoch counter incremented whenever an authorized failover transition occurs.
- `lease_holder`: Identifier of the cluster master or failover orchestrator.
- `lease_expires_at`: Explicit expiration timestamp for failover leases.
- `fencing_token`: Generation token incremented on lease state changes.

### 2.2 Server-Side Single-Writer Fence Trigger
A PostgreSQL `BEFORE INSERT OR UPDATE OR DELETE` trigger `trg_fence_make_orders` executes `check_single_writer_fence()`:
- **Fence Rule 1:** If `active_primary = 'truenas'`, direct client writes to Supabase from roles `anon` or `authenticated` are **hard-fenced** with error:
  `ERROR 55000: FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Direct client writes to Supabase are fenced to prevent split-brain.`
- **Fence Rule 2:** If `active_primary = 'supabase'`, but `lease_expires_at < NOW()`, writes are fenced with:
  `ERROR 55000: FENCED_WRITE_ERROR: Supabase failover lease expired. Write fenced to prevent stale split-brain.`
- **Exemptions:** Server-side migration maintenance (`postgres`), background worker (`service_role`), and pull daemon (`nas_replicator`) bypass the trigger.

### 2.3 Client-Side Offline Buffering (Durable SQLite Outbox)
Per-client circuit breaker TCP probes no longer establish write authority. When an individual workstation loses connectivity to TrueNAS:
1. The client queries `cluster_failover_leases`.
2. Because `active_primary === 'truenas'`, the workstation recognizes it is in a local network partition, **not** an authoritative cluster failover.
3. The mutation is immediately routed to `DurableOutboxService.getInstance().enqueueSingle()`, persisting the write into the local SQLite Write-Ahead Logging (WAL) queue (`lesoft_durable_outbox.db`).
4. The UI receives an optimistic acknowledgement with `buffered_locally: true`.
5. When TrueNAS connectivity is re-established, the outbox worker drains mutations directly to TrueNAS in strict dependency order.
6. Zero writes are sent to Supabase during normal operations.

---

## 3. Empirical Verification Evidence

| Test Suite / Script | Verification Target | Result | Evidence |
| :--- | :--- | :--- | :--- |
| `supabase/migrations/20261104220000_phase2_3_failover_and_replication_hardening.sql` | Table creation, triggers, RLS policies | **PASSED** | Executed cleanly on disposable PostgreSQL 17.6 database. |
| `scripts/test-fence.sql` | Trigger raises `FENCED_WRITE_ERROR` on unprivileged client write | **PASSED** | Direct client write halted with `ERROR 55000: FENCED_WRITE_ERROR`. |
| `tests/integration/multi-station-failover.test.ts` | Multi-workstation partition vs healthy station concurrent writes | **PASSED (3/3)** | Station A buffered to SQLite outbox; Station B & Portal committed to TrueNAS; zero split-brain divergence. |
| `tests/integration/failover-edge-cases.test.ts` | 15-scenario edge case regression suite | **PASSED (15/15)** | Network timeout, 504 gateway, RLS classification, outbox retry, and recovery verified. |
| `tests/make/failover-engine.test.ts` | Dual-database failover engine unit suite | **PASSED (34/34)** | Health probes, cooldown backoff, retention audit, and client routing verified. |

---

## 4. Release Decision

The single-writer fencing protocol has been designed, implemented, and verified in disposable Docker staging.  
However, because Phase 2.3 is an engineering remediation and verification phase, and zero changes have been deployed to production TrueNAS or Supabase Cloud:

**FINAL VERDICT: STRICT NO-GO FOR PRODUCTION RELEASE**

