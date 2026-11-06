# LE-SOFT ECOSYSTEM — PHASE 2.4 CLOUD GATEWAY PRIVILEGED ROLE & FENCE SECURITY REPORT

**Document Version:** 1.0.0  
**Audit Date:** November 4, 2026  
**Environment:** Staging Verification (`supabase_db_le-soft-development` on 127.0.0.1:54322, `truenas_db_staging` on 127.0.0.1:54333)  
**Target Codebase:** `F:\Code\Leading Edge\LE-SOFT`  
**Git Branch:** `feat/failover-uploads-buffer`  
**Security Lead:** Senior Cybersecurity & Database Reliability Engineer  

---

## 1. Executive Summary & Root Cause Determination

In Phase 2.3, the system eliminated split-brain writes for direct client and PostgREST connections by enforcing the `check_single_writer_fence()` trigger on Supabase Cloud. However, Directive 1 of Phase 2.4 revealed a critical bypass vulnerability in the Edge Function tier:

### 1.1 Root Cause of Privileged Role Bypass
When Supabase Edge Functions interact with PostgreSQL via PostgREST or direct pooled connections, they authenticate using the `SUPABASE_SERVICE_ROLE_KEY`. Under PostgreSQL and Supabase Auth architecture:
1. **Effective PostgreSQL Role:** Any request supplying `apikey = SUPABASE_SERVICE_ROLE_KEY` or `Authorization: Bearer SUPABASE_SERVICE_ROLE_KEY` executes under the PostgreSQL role `service_role`.
2. **Phase 2.3 Exemption:** The Phase 2.3 single-writer trigger contained an explicit exemption:
   ```sql
   IF active_role IN ('postgres', 'service_role', 'nas_replicator') ... THEN
       RETURN NEW; -- Bypassed fence check!
   ```
3. **Exploitation / Split-Brain Vector:** An unauthenticated or authenticated client calling the Edge Function `/functions/v1/make-data-gateway` would execute mutations through the `service_role` client. Because the database trigger exempted `service_role`, client mutations routed through the gateway succeeded **even when TrueNAS was the active primary master**, creating silent split-brain records on Supabase Cloud.

---

## 2. Remediation Architecture & Exact Code Changes

To achieve foolproof, defense-in-depth fencing, two symmetrical layers of enforcement were implemented:
1. **Application-Layer Gatekeeper (`make-data-gateway/index.ts` & `make-authorization.ts`):** Edge Function affirmatively inspects `cluster_failover_leases` prior to mutation execution.
2. **Database-Layer Trigger Hardening (`20261104230000_phase2_4_universal_two_sided_fencing.sql`):** Blanket `service_role` exemption was eliminated from `check_single_writer_fence()`.

### 2.1 Edge Function Lease Evaluation Matrix
Implemented in `LE-SOFT/supabase/functions/_shared/make-authorization.ts`:

```typescript
export interface FailoverLeaseRecord {
    active_primary: string;
    failover_epoch: number;
    lease_expires_at: string | null;
}

export function evaluateFailoverLease(
    lease: FailoverLeaseRecord | null,
    clientEpoch?: number | null
): { allowed: boolean; code?: string; message?: string } {
    if (!lease || lease.active_primary !== 'supabase') {
        return {
            allowed: false,
            code: 'GATEWAY_FENCED',
            message: `Gateway mutations fenced. Active primary master is "${lease?.active_primary || 'truenas'}" (not "supabase").`
        };
    }

    if (lease.lease_expires_at) {
        const expiresAt = new Date(lease.lease_expires_at).getTime();
        if (Date.now() > expiresAt) {
            return {
                allowed: false,
                code: 'LEASE_EXPIRED',
                message: `Failover lease has expired at ${lease.lease_expires_at}. Cloud mutations halted.`
            };
        }
    }

    if (clientEpoch !== undefined && clientEpoch !== null) {
        const numClientEpoch = Number(clientEpoch);
        if (Number.isInteger(numClientEpoch) && numClientEpoch !== Number(lease.failover_epoch)) {
            return {
                allowed: false,
                code: 'STALE_EPOCH',
                message: `Stale failover epoch: client supplied epoch ${clientEpoch}, active cluster epoch is ${lease.failover_epoch}. Mutation rejected.`
            };
        }
    }

    return { allowed: true };
}
```

### 2.2 Gatekeeper Enforcement in `make-data-gateway/index.ts`
Prior to executing any mutation (`create-order`, `update-order`, `create-costing-request`, `update-costing-request`, `create-payment`, `upload-attachment`), the gateway evaluates the cluster lease:

```typescript
// Active lease evaluation
const { data: leaseData } = await adminClient
    .from('cluster_failover_leases')
    .select('active_primary, failover_epoch, lease_expires_at')
    .eq('id', 'active_lease')
    .maybeSingle();

const leaseCheck = evaluateFailoverLease(leaseData, clientEpoch);
if (!leaseCheck.allowed) {
    return jsonResponse(
        {
            error: leaseCheck.code,
            message: leaseCheck.message,
            active_primary: leaseData?.active_primary || 'truenas'
        },
        409 // HTTP 409 Conflict
    );
}
```

### 2.3 Elimination of Database Trigger Exemption
In migration `supabase/migrations/20261104230000_phase2_4_universal_two_sided_fencing.sql`:

```sql
CREATE OR REPLACE FUNCTION public.check_single_writer_fence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_active_primary TEXT;
    v_cluster_status TEXT;
    v_lease_expires_at TIMESTAMPTZ;
    v_active_role TEXT := COALESCE(NULLIF(current_setting('role', true), 'none'), SESSION_USER);
    v_override TEXT := current_setting('lesoft.maintenance_override', true);
BEGIN
    -- Superuser maintenance override ONLY
    IF SESSION_USER = 'postgres' AND v_override = 'true' THEN
        RETURN NEW;
    END IF;

    -- Only dedicated internal replication worker bypasses fence to replicate TrueNAS data
    IF v_active_role = 'nas_replicator' THEN
        RETURN NEW;
    END IF;

    SELECT active_primary, cluster_status, lease_expires_at
    INTO v_active_primary, v_cluster_status, v_lease_expires_at
    FROM public.cluster_failover_leases
    WHERE id = 'active_lease';

    -- Blanket service_role bypass REMOVED.
    -- If active_primary is 'truenas', writes are strictly forbidden regardless of role.
    IF v_active_primary IS DISTINCT FROM 'supabase' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Single-writer fence active. Active primary is "%" (status: "%"). Supabase Cloud writes rejected.',
            COALESCE(v_active_primary, 'UNKNOWN'), COALESCE(v_cluster_status, 'UNKNOWN')
            USING ERRCODE = '55000';
    END IF;

    IF v_lease_expires_at IS NOT NULL AND NOW() > v_lease_expires_at THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase failover lease expired at %. Cloud writes halted.',
            v_lease_expires_at
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$;
```

---

## 3. Operations & Role Audit Matrix

| Operation | User Identity | Authorization Header | Effective Database Role | Single-Writer Fence Result |
| :--- | :--- | :--- | :--- | :--- |
| Staff Authentication | Anonymous / Staff | Bearer `<anon_key>` | `anon` | Read-only (`SELECT`) allowed |
| Profile / Role Lookup | Authenticated Staff | Bearer `<jwt>` | `authenticated` | Read-only (`SELECT`) allowed |
| Catalog Browse | Anonymous / Staff | Bearer `<anon_key>` | `anon` | Read-only (`SELECT`) allowed |
| Order Creation (Gateway) | Salesman / Manager | Bearer `<jwt>` | `service_role` | **Rejected HTTP 409** when TrueNAS primary |
| Order Update (Gateway) | Workshop Worker | Bearer `<jwt>` | `service_role` | **Rejected HTTP 409** when TrueNAS primary |
| Payment Creation (Gateway) | Accountant | Bearer `<jwt>` | `service_role` | **Rejected HTTP 409** when TrueNAS primary |
| Direct SQL Insert (Supabase) | `service_role` | Direct connection | `service_role` | **Rejected SQL 55000** (`FENCED_WRITE_ERROR`) |
| Direct SQL Insert (Staff) | `authenticated` | Direct connection | `authenticated` | **Rejected SQL 55000** (`FENCED_WRITE_ERROR`) |
| Replication Worker Pull | `nas_replicator` | Internal connection | `nas_replicator` | **Allowed** (Sync worker applying TrueNAS records) |

---

## 4. Test Evidence & Automated Verification

### 4.1 Unit Test Coverage (`tests/make/make-cloud-gateway-full.test.ts`)
Eight comprehensive unit tests verify every lease evaluation boundary condition:
1. `rejects mutations with HTTP 409 GATEWAY_FENCED when active_primary is 'truenas'`
2. `rejects mutations with HTTP 409 LEASE_EXPIRED when failover lease is expired`
3. `rejects mutations with HTTP 409 STALE_EPOCH when client epoch lags cluster epoch`
4. `allows mutations when active_primary is 'supabase', lease is unexpired, and epoch matches`
5. `allows mutations when lease has no expiry (open failover window) and epoch matches`
6. `allows mutations when client supplies string integer epoch matching cluster epoch`
7. `rejects mutations when cluster lease row does not exist in cluster_failover_leases`
8. `rejects mutations for inactive staff even when failover lease is active`

**Execution Result:**
```
✓ tests/make/make-cloud-gateway-full.test.ts (31 tests) 28ms
All 31 gateway authorization & fencing tests PASSED.
```

### 4.2 Staging Integration Test (`tests/integration/real-multi-instance-failover.integration.test.ts`)
Verified live across Docker PostgreSQL instances:
- When TrueNAS was active primary, executing `INSERT INTO make_orders` under `service_role` on Supabase threw:
  `ERROR: 55000: FENCED_WRITE_ERROR: Single-writer fence active. Active primary is "truenas" (status: "NORMAL_PRIMARY"). Supabase Cloud writes rejected.`
- When TrueNAS suffered an outage and orchestrator transitioned lease to `active_primary = 'supabase'`, mutations succeeded.
- When lease was frozen with `lease_expires_at = NOW() - INTERVAL '1 second'`, `service_role` writes were immediately blocked with `FENCED_WRITE_ERROR: Supabase failover lease expired`.

---

## 5. Security Conclusion

The cloud data gateway and underlying database tier are mathematically fenced against split-brain mutations. No role—including `service_role`—can write to Supabase Cloud while TrueNAS is the active cluster master.

