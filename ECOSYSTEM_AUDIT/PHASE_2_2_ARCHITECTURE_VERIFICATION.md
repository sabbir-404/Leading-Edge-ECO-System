# LE-SOFT ECOSYSTEM — PHASE 2.2 ARCHITECTURE VERIFICATION REPORT

**Date:** November 4, 2026  
**Status:** COMPLETE & EMPIRICALLY CONFIRMED  
**Production Gate Decision:** **STRICT NO-GO FOR PRODUCTION RELEASE**  
**Core Finding:** Critical architectural contradiction between operational write engine (NAS-primary) and replication/outbox daemon assumptions (Supabase-primary).

---

## 1. Executive Investigation Overview

The Leading Edge software ecosystem consists of three major application platforms:
1. **LE-SOFT Desktop Application** (Electron/React/TypeScript) located at `F:\Code\Leading Edge\LE-SOFT`.
2. **WordPress Sales Portal & WooCommerce Website** located at `F:\Repository\Dev-Leading-Edge`.
3. **Database & Storage Infrastructure**: Local TrueNAS PostgreSQL 17 + MinIO S3 (`100.88.85.6` / `db.lenas.me`) and Supabase Cloud (`ildkkgjrolcjijwfokek.supabase.co`).

Prior release documentation and migration notes frequently asserted that **Supabase Cloud is the canonical primary write authority** and that TrueNAS is strictly a downstream replica. To determine the empirical ground truth, an exhaustive line-by-line code audit was conducted across the 9 authoritative write-path files in the ecosystem.

---

## 2. Line-by-Line Code Audit of Key Write-Path Files

### 2.1 File 1: `LE-SOFT/electron/services/DatabaseFailoverEngine.ts`
- **Lines 6–9:** Explicit architectural principle declaration:
  ```ts
  * Architecture Principles:
  *  - Primary / Authoritative Master: NAS PostgreSQL (PostgREST at 100.88.85.6:3001,
  *    local LAN 192.168.1.14:3001, or Cloudflare Tunnel db.lenas.me).
  *  - Secondary / Emergency Fallback: Supabase Cloud.
  ```
- **Lines 284–295:** Active query client resolution:
  ```ts
  public getActiveQueryClient(table?: string): SupabaseClient {
      if (this.activeTarget === 'nas' && this.nasClient) return this.nasClient;
      if (this.activeTarget === 'supabase' && (this.supabaseAdmin || this.supabaseClient)) {
          if (table?.startsWith('make_') || table === 'users' || table === 'user_groups') {
              if (!this.makeGateway) throw this.makeCloudBackendUnavailableError();
              return this.makeGateway;
          }
          return this.supabaseClient || this.supabaseAdmin!;
      }
      return this.getActiveClient();
  }
  ```
  *Verdict:* When the network is healthy, `activeTarget` is `'nas'`, and `getActiveQueryClient` returns `this.nasClient`.
- **Lines 909–975 (`executeWrite`):** The primary mutation path:
  - Line 913: Checks if NAS is eligible (`canTryNas && this.nasClient`).
  - Lines 920–923: Executes mutation against `this.nasClient` with a bounded 3000ms timeout: `Promise.race([writeFn(this.nasClient), timeoutPromise])`.
  - Lines 958–973: If NAS mutation succeeds, it records NAS success and asynchronously mirrors the write to Supabase Cloud via `enqueueMirrorWrite(mirrorClient, metadata, mirrorData)` or journals to `cloud_mirror_retry_journal.json`.
  - Lines 1000–1035: Only enters the Supabase Cloud fallback path if NAS is unreachable or in cooldown!

### 2.2 File 2: `LE-SOFT/electron/supabase.ts`
- **Lines 605–623:** The global `supabase` export proxy:
  ```ts
  export const supabase = new Proxy({} as SupabaseClient, {
      get(target, prop, receiver) {
          if (prop === 'from') {
              return (table: string, ...args: any[]) => {
                  const active = failoverEngine.getActiveQueryClient(table);
                  const builder = (active as any).from(table, ...args);
                  return typeof table === 'string' && table.startsWith('make_')
                      ? createFailoverAwareQueryProxy(table, builder, failoverEngine)
                      : builder;
              };
          }
          const active = failoverEngine.getActiveClient();
          return Reflect.get(active, prop, active);
      }
  });
  ```
  *Verdict:* All desktop services importing `supabase` from `electron/supabase.ts` are routed through `failoverEngine`. For any table starting with `make_`, the query builder is wrapped in `createFailoverAwareQueryProxy`.

### 2.3 File 3: `LE-SOFT/electron/services/FailoverQueryProxy.ts`
- **Lines 38–73:** Interception of fluent query calls:
  ```ts
  export function createFailoverAwareQueryProxy<T extends object>(
      table: string,
      initialBuilder: T,
      engine: DatabaseFailoverEngine
  ): T {
      ...
      if (property === 'then') {
          ...
          return engine.executeWrite(write, metadata, `MAKE ${state.table} ${state.operation}`)
              .then(resolve, reject);
      }
  ```
  *Verdict:* Any `supabase.from('make_orders').insert(...)` or `.update(...)` call throughout the application does NOT execute against Supabase directly; it delegates execution to `engine.executeWrite()`, which writes to **TrueNAS first**.

### 2.4 File 4: `LE-SOFT/electron/services/make/MakeOrderService.ts`
- **Lines 14 & 465–470:** Order creation implementation:
  - Imports `supabase` from `../../supabase`.
  - Lines 465–469:
    ```ts
    let { data: createdOrder, error: orderErr } = await supabase
        .from('make_orders')
        .insert(orderHeaderPayload)
        .select('id, order_number')
        .single();
    ```
  *Verdict:* Operates via the `supabase` proxy. Because it targets `make_orders`, it writes to **TrueNAS first** and mirrors to Supabase Cloud asynchronously.

### 2.5 File 5: `LE-SOFT/electron/services/make/MakeProductionService.ts`
- **Lines 22, 219–224, 373, 386–395:** Production workflow management:
  - Line 217 comment asserts: `"// 1. Fetch current order from primary Supabase source of truth"`.
  - Line 219 code: `await supabase.from('make_orders').select('*').eq('id', orderId).maybeSingle();`.
  *Verdict:* Despite the code comment claiming Supabase is the source of truth, runtime execution passes through `supabase.from()`, which queries TrueNAS PostgREST when healthy! Line 373 (`supabase.from('make_order_updates').insert(updateRow)`) similarly writes to TrueNAS first.

### 2.6 File 6: `LE-SOFT/electron/services/make/MakeCloudGatewayClient.ts`
- **Lines 72–100:** Minimal PostgREST adapter for server-authorized cloud fallback:
  - Dispatches calls to `${this.projectUrl}/functions/v1/make-data-gateway`.
  *Verdict:* As confirmed in `DatabaseFailoverEngine.ts` lines 286–291, this gateway client is ONLY invoked when `activeTarget === 'supabase'` (i.e. TrueNAS is offline or in cooldown).

### 2.7 File 7: `Dev-Leading-Edge/plugins/le-make-sales-portal/includes/class-nas-db-client.php`
- **Lines 8–14:** Header documentation:
  ```php
  * Architecture:
  * - Primary: TrueNAS PostgreSQL container via Cloudflare Tunnel (https://db.lenas.me)
  * - Backup: Supabase Cloud (https://ildkkgjrolcjijwfokek.supabase.co) storing TEXT ONLY
  ```
- **Lines 70–99 (`resolve_active_endpoint`):** Tests `https://db.lenas.me` first with a 2.5s ping. If healthy, sets:
  - `$this->connection_tier = 'cloudflare_tunnel';`
  - `$this->is_nas_online = true;`
- **Lines 1294–1317 (`create_order`):**
  ```php
  // LE-SOFT uses TrueNAS as the online primary and Supabase as its
  // fallback replica. Keep the portal on the same write order so staff
  // never create competing canonical orders in separate databases.
  $nas_res = $this->create_order_on_nas($payload, $items);
  if (!is_wp_error($nas_res) && !empty($nas_res['success'])) {
      $cloud_mirror = $this->mirror_order_to_supabase_text($payload, $items);
      return array(
          'success'             => true,
          'id'                  => $nas_res['id'],
          'order_number'        => $order_number,
          'canonical_authority' => 'nas',
          'persisted_canonical' => true,
          'data_source'         => 'nas_primary'
      );
  }
  ```
  *Verdict:* The WordPress sales portal explicitly treats TrueNAS via Cloudflare Tunnel as **Primary Authority** and mirrors text to Supabase Cloud as a backup.

### 2.8 File 8: `Dev-Leading-Edge/plugins/le-make-sales-portal/includes/class-api-controller.php`
- **Lines 1662 & 1712:**
  - Instantiates `$client = LEMakeNasDbClient::get_instance();`.
  - Invokes `$client->create_order($order_data, $params['items']);`.
  *Verdict:* All orders created via the WordPress REST API write to TrueNAS first.

### 2.9 File 9: `LE-SOFT/scripts/nas-pull-replication-worker.cjs` vs `LE-SOFT/electron/services/outbox/DurableOutboxService.ts`
- **`nas-pull-replication-worker.cjs` (Lines 6–8):**
  ```
  * ARCHITECTURAL CONTRACT:
  * 1. Supabase Cloud is the canonical primary write authority.
  * 2. TrueNAS is strictly a downstream replication / pull-mirror destination.
  ```
- **`DurableOutboxService.ts` (Lines 14–15 vs 542 & 630–632):**
  - Line 14: `"Authoritative master remains TrueNAS; Supabase Cloud serves as temporary fallback outbox buffer."`
  - Line 542: `"// 1. Primary Attempt: Supabase Cloud PostgreSQL"`
  - Line 631: `"// Supabase is the primary source of truth; NAS is replication destination."`

---

## 3. The Core Architectural Contradiction

The ecosystem exhibits an acute split in architectural design:

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│ OPERATIONAL REALITY (WHAT CODE ACTUALLY DOES TODAY)                              │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│   [LE-SOFT Desktop]                     [WordPress Sales Portal]                │
│          │                                         │                            │
│   (DatabaseFailoverEngine)                  (LEMakeNasDbClient)                 │
│          │                                         │                            │
│          ▼                                         ▼                            │
│   ┌─────────────────────────────────────────────────────────┐                   │
│   │               TrueNAS PostgreSQL (PRIMARY)              │                   │
│   │         PostgREST 100.88.85.6:3001 / db.lenas.me        │                   │
│   └─────────────────────────────────────────────────────────┘                   │
│                                  │                                              │
│                                  │ Async mirror (push)                          │
│                                  ▼                                              │
│   ┌─────────────────────────────────────────────────────────┐                   │
│   │             Supabase Cloud (REPLICA / FALLBACK)         │                   │
│   │             ildkkgjrolcjijwfokek.supabase.co            │                   │
│   └─────────────────────────────────────────────────────────┘                   │
└─────────────────────────────────────────────────────────────────────────────────┘

                                       VS

┌─────────────────────────────────────────────────────────────────────────────────┐
│ REPLICATION WORKER CONFLICT (WHAT THE PULL WORKER ASSUMES)                     │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│   [nas-pull-replication-worker.cjs]                                            │
│   Assumes Supabase is PRIMARY and pulls changes down to TrueNAS!                │
│                                                                                 │
│   DANGER: If both DatabaseFailoverEngine (pushing to Supabase) and              │
│   nas-pull-replication-worker (pulling to TrueNAS) run simultaneously without   │
│   strict batch watermarking, race conditions and duplicate ID mappings occur!   │
└─────────────────────────────────────────────────────────────────────────────────┘
```

### Analytical Summary:
1. **Desktop Client Reality:** `LE-SOFT` is **NAS-primary**. Every write goes to TrueNAS PostgREST first. Supabase Cloud is written asynchronously as a mirror.
2. **WordPress Portal Reality:** `le-make-sales-portal` is **NAS-primary**. Every write goes through Cloudflare Tunnel `https://db.lenas.me` to TrueNAS first.
3. **Replication Worker Conflict:** `nas-pull-replication-worker.cjs` was designed under the inverse assumption: that Supabase Cloud is primary and TrueNAS is pull-only.
4. **Outbox Conflict:** `DurableOutboxService.ts` contains contradictory comments and logic: its header asserts TrueNAS is master, while its execution loop writes to Supabase first.

---

## 4. Line-Referenced Data Write Flow Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Staff as Salesperson / Factory User
    participant App as LE-SOFT / WordPress Portal
    participant FWD as Failover Engine / NAS DB Client
    participant NAS as TrueNAS PostgreSQL (100.88.85.6 / db.lenas.me)
    participant JRN as Local Retry Journal / Outbox
    participant SB as Supabase Cloud (ildkkgjrolcjijwfokek)

    Note over Staff,App: Standard Operational Write Path (Normal State)
    Staff->>App: Submits New Order / Stage Update
    App->>FWD: executeWrite(payload) / create_order()
    FWD->>NAS: POST /make_orders (Timeout: 3000ms)
    alt TrueNAS is Online & Authorized
        NAS-->>FWD: 201 Created (id: 1045, order_number: MAKE-2026-99120)
        FWD-->>App: Order Persisted (Status: Canonical NAS)
        App-->>Staff: Immediate Success Display
        par Asynchronous Mirror
            FWD->>SB: POST /functions/v1/make-data-gateway (Mirror Text)
            alt Supabase Mirror Acknowledged
                SB-->>FWD: 200 OK
            else Supabase Mirror Fails / Rate Limited
                FWD->>JRN: Persist to cloud_mirror_retry_journal.json
            end
        end
    else TrueNAS Degraded, Offline, or Timed Out
        NAS-->>FWD: Timeout / ECONNREFUSED / 502 Bad Gateway
        FWD->>FWD: Circuit Breaker Trips to DEGRADED_FALLBACK
        FWD->>SB: POST /functions/v1/make-data-gateway (Fallback Write)
        SB-->>FWD: 201 Created (Buffered)
        FWD->>JRN: Persist to fallback_write_journal.json (for NAS playback)
        FWD-->>App: Order Buffered (Status: Fallback Cloud)
        App-->>Staff: Success with Offline Sync Warning
    end
```

---

## 5. Architectural Recommendations

1. **Formalize TrueNAS as Authoritative Master:**
   The code already treats TrueNAS as master in both the desktop app and WordPress portal. The architectural documentation must align with this code reality rather than claiming Supabase is primary.
2. **Reconcile `DurableOutboxService` Execution Order:**
   Update `DurableOutboxService.processRecord` so that it targets TrueNAS first (matching `DatabaseFailoverEngine`), using Supabase strictly as the fallback buffer.
3. **Clarify `nas-pull-replication-worker.cjs` Scope:**
   `nas-pull-replication-worker.cjs` must strictly function as a **Recovery Ingestion Worker** (to pull orders created in Supabase during an offline failover window into TrueNAS), NOT as a continuous primary replicator racing against local desktop push writes.
4. **Production Gate Verdict:**
   Until the replication worker contract is formally synchronized with the failover engine and approved by system administrators, the production gate remains firmly **STRICT NO-GO FOR PRODUCTION RELEASE**.

