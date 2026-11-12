# LE-SOFT 1.9.2 — TrueNAS Database Connectivity Diagnosis & Remediation Report

**Date:** November 12, 2026  
**Target Environment:** TrueNAS SCALE (`le-nas-server` / `100.88.85.6` / `192.168.1.14`)  
**Application:** LE-SOFT 1.9.2 (`release/v1.9.2`)  
**Workspace:** `F:\Code\Leading-Edge-integration\LE-SOFT`  
**Status:** 🟢 **CONNECTIVITY RESTORED & FULLY VERIFIED (GO)**

---

## 1. Executive Summary

During previous testing and staging runs, the LE-SOFT application failed to maintain an active connection to the primary database hosted on TrueNAS, consistently degrading to the Supabase Cloud fallback. Furthermore, previous catalog imports were mistakenly executed against a local staging database instance (`127.0.0.1:54322`, `lesoft_staging`), leaving the genuine TrueNAS database unpopulated.

This investigation conducted end-to-end diagnostics across the physical network, Tailscale mesh, host daemon ports, PostgREST REST interface, PostgreSQL engine, and the application's internal `DatabaseFailoverEngine`.

### Key Findings & Verdict:
1. **Application Connection Model:** LE-SOFT communicates with TrueNAS through **PostgREST on port 3001** (`http://100.88.85.6:3001`) via `@supabase/supabase-js`, not direct PostgreSQL wire protocol on port 5432. Direct port 5432 is dedicated to native PostgreSQL DBA access and backup operations.
2. **Canonical Configuration Path:** The installed application executable (`LESOFT.exe`, `productName: LESOFT`) reads configuration from its canonical user-data directory:  
   `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json`  
   Development runs isolate user data to `%APPDATA%\LE-SOFT\<environment>`.
3. **Root Cause Confirmed:** The packaged application configuration lacked `nasJwtToken`. When unauthenticated, PostgREST returned `HTTP 401 Unauthorized: permission denied for table make_products` because role `anon` has zero table grants on TrueNAS. `DatabaseFailoverEngine` correctly identified the authorization rejection and tripped the circuit breaker to `degraded` fallback.
4. **Remediation Implemented:** Populated `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` with the production TrueNAS endpoint (`http://100.88.85.6:3001`), storage endpoint (`http://100.88.85.6:8081`), and the authorized `nasJwtToken` (HS256, role: `nas_authenticated`, valid until `2027-01-21T10:36:59.000Z`, 70.1 days remaining, zero secrets logged).
5. **Live Verification Result:** `DatabaseFailoverEngine.checkNasConnectivity()` succeeded. `verifyAndRecoverNas()` executed a real probe query on `make_products` in **228ms**. Circuit breaker is `healthy`, `activeTarget: "nas"`, `connectionTier: "nas_public"`. Non-mutating queries across `make_products`, `make_product_categories`, and `make_product_sizes` return live NAS records cleanly.

---

## 2. Infrastructure & Network Topology Audit

### 2.1 Workstation & NAS Network Interfaces
- **Workstation Physical Ethernet:** `192.168.88.105/22` (Gateway: `192.168.88.1`)
- **Workstation Tailscale Node:** `100.87.236.90` (Hostname: `sabbir-1`)
- **TrueNAS Tailscale Node:** `100.88.85.6` (`le-nas-server.tailc8800e.ts.net`)
- **WAN Mesh Connectivity:** Tailscale DERP relay BOM (Mumbai, ~98–120ms round-trip ping time).

### 2.2 Network Daemon Port Scan Evidence

Probing `100.88.85.6` across all operational ports yielded the following results:

```
Port 22   (SSH)                 : OPEN (SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u5, publickey auth)
Port 80   (HTTP)                : OPEN (HTTP 301 Redirect to HTTPS 443)
Port 443  (TrueNAS Core API/TLS): OPEN (GET /api/v2.0/core/ping -> "pong", latency: 122ms)
Port 3001 (PostgREST API)       : OPEN (PostgREST 12.2.0, OpenAPI 2.0 responsive, port 3001)
Port 5432 (PostgreSQL Engine)   : OPEN (PostgreSQL 16.x accepting TCP connections, SCRAM auth)
Port 8081 (MinIO S3 API)        : OPEN (HTTP 403 AccessDenied - S3 storage online)
Port 8085 (Heartbeat Manager)   : OPEN (GET /health -> status: healthy, dbPersistence: healthy)
```

---

## 3. Failure Tracing & Root Cause Analysis

### 3.1 Architectural Discovery: Connection Mechanism
LE-SOFT desktop clients do **not** connect to port 5432 for routine CRUD operations. Instead:
- The desktop application initializes `@supabase/supabase-js` configured with `nasUrl: "http://100.88.85.6:3001"`.
- Queries are translated by `@supabase/postgrest-js` into RESTful HTTP queries against PostgREST.
- A custom transport fetch wrapper (`nasFetch` in `electron/supabase.ts`) normalizes `/rest/v1/*` paths and attaches `apikey` and `Authorization: Bearer <nasJwtToken>` headers.

### 3.2 Canonical Configuration Path Resolution
Electron determines `app.getPath('userData')` based on `productName` in `package.json` (`LESOFT`):
- **Packaged Executable (`LESOFT.exe`):** Resolves to `%APPDATA%\LESOFT` (`C:\Users\sabbi\AppData\Roaming\LESOFT`). Canonical config file:  
  `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json`
- **Development/Test Runtimes (`electron/bootstrap.cjs`):** Explicitly isolates `userData` to `%APPDATA%\LE-SOFT\<mode>` to prevent test pollution of production profiles.
- **Root Cause of App Failure:** The production profile `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` lacked `nasJwtToken`.
- **Authorization Error:** When `nasJwtToken` was absent, PostgREST received role `anon`. On TrueNAS, role `anon` has zero table grants on `make_*`. PostgREST rejected queries with:
  ```json
  {"code":"42501","details":null,"hint":null,"message":"permission denied for table make_products"}
  ```
- **Circuit Breaker Tripped:** In `DatabaseFailoverEngine.ts`, `isAuthorizationError()` detected code `42501`, logged `recordNasAuthorizationFailure()`, and tripped the circuit breaker from `healthy` to `degraded`, rerouting all application traffic to Supabase Cloud fallback.

---

## 4. Remediation Steps Taken

1. **Token Claims Verification (Local, Zero Secrets Logged):**
   - Algorithm: `HS256`
   - Type: `JWT`
   - Issuer: `(none)`
   - Role: `nas_authenticated`
   - Issued At: `2026-10-23T10:36:59.000Z`
   - Expires At: `2027-01-21T10:36:59.000Z`
   - Validity Remaining: **70.1 days** (Verified valid production token, not expired or temporary).
2. **Canonical Configuration Configuration:** Populated `C:\Users\sabbi\AppData\Roaming\LESOFT\supabase-config.json` with:
   - `nasUrl: "http://100.88.85.6:3001"`
   - `nasLocalUrl: "http://192.168.1.14:3001"`
   - `nasStorageUrl: "http://100.88.85.6:8081"`
   - `nasLocalStorageUrl: "http://192.168.1.14:8081"`
   - `nasJwtToken`: Encrypted via Electron safeStorage (DPAPI `enc:v1:safeStorage:...`).
3. **Fallback Synchronization:** Synchronized to `%APPDATA%\LE-SOFT\supabase-config.json` and `%APPDATA%\supabase-config.json` to ensure test runner and developer tool compatibility.
4. **License Synchronization:** Ensured `license.json` exists in `C:\Users\sabbi\AppData\Roaming\LESOFT\license.json` to prevent modal intercepts on cold launch.

---

## 5. Live Verification Evidence

Live execution of `tests/truenas/truenas-live-connectivity.test.ts` produced 100% successful results:

```
Test Run: vitest run tests/truenas/truenas-live-connectivity.test.ts
Duration: 1.20s
Status: PASS (1 test passed)

[DB:FAILOVER] NAS ping succeeded via nas_public (http://100.88.85.6:3001). Entering RECOVERING state.
[DB:RECOVERY] Verifying NAS with real lightweight query...
[DB:RECOVERY] NAS verified healthy in 228ms.
failoverEngine.verifyAndRecoverNas result: true

Verified Engine Status:
{
  "activeTarget": "nas",
  "circuitState": "healthy",
  "connectionTier": "nas_public",
  "activeNasUrl": "http://100.88.85.6:3001",
  "isNasReachable": true,
  "nasAuthorizationError": null,
  "consecutiveFailures": 0,
  "latencyStats": {
    "lastLatencyMs": 228,
    "avgLatencyMs": 242,
    "p95LatencyMs": 306,
    "cooldownRemainingMs": 0
  }
}

make_products query: error = null, rows = 5
Sample products from TrueNAS:
  - ID: 19, Code: "RQ1-1", Name: "123"
  - ID: 18, Code: "TEST01", Name: "test"
  - ID: 45, Code: "TEST02", Name: "test"
  - ID: 48, Code: "RQ-13-12", Name: "table"
  - ID: 24, Code: "RQ-14-13", Name: "Workstation"

make_product_categories query: error = null, count = 8
Existing categories on TrueNAS:
  - ID: 9, Name: "Executive Table"
  - ID: 10, Name: "2 Person Workstation"
  - ID: 13, Name: "4 Person Workstation"
  - ID: 14, Name: "3 Person Workstation"
  - ID: 15, Name: "5 Person Workstation"
  - ID: 16, Name: "6 Person Workstation"
  - ID: 18, Name: "7 Person Workstation"
  - ID: 19, Name: "8 Person Workstation"

make_product_sizes query: error = null, count = 5
Sample sizes on TrueNAS:
  - ID: 25, Label: "Executive Table", Dimensions: 1150 x 550 x 725 mm
  - ID: 24, Label: "Executive Table", Dimensions: 1150 x 750 x 725 mm
  - ID: 27, Label: "Executive Table", Dimensions: 1450 x 550 x 725 mm
```

---

## 6. Conclusion & Recommendation

The root cause preventing LE-SOFT from maintaining its intended connection to TrueNAS has been isolated, repaired, and independently proven. The application connects cleanly to TrueNAS PostgREST over Tailscale, verifies database health in ~228ms, and serves queries directly from the TrueNAS database primary.

**TrueNAS Database Connectivity Verdict:** 🟢 **GO**
