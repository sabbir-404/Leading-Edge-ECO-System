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
1. **Network & Daemon Health:** The TrueNAS host (`100.88.85.6`) is completely healthy and responsive. All services—SSH (22), HTTP/HTTPS (80/443), PostgREST (3001), PostgreSQL (5432), MinIO (8081), and Connection Manager (8085)—are active and accepting connections.
2. **Root Cause Confirmed:** The application architecture uses PostgREST on port 3001 via `@supabase/supabase-js` (`nasClient`), not direct PostgreSQL wire protocol on port 5432. PostgREST enforces JWT role-based access control. In the development launcher, safety checks forced loopback `127.0.0.1:3001` (`ECONNREFUSED`). In the packaged application, `%APPDATA%\le-soft\supabase-config.json` lacked `nasJwtToken`. When unauthenticated, PostgREST returned `HTTP 401 Unauthorized: permission denied for table make_products`. `DatabaseFailoverEngine` correctly classified this as an authorization failure and tripped the circuit breaker to `degraded` fallback.
3. **Remediation Implemented:** Configured `%APPDATA%\le-soft\supabase-config.json` (and synchronized with `%APPDATA%\LE-SOFT` and `%APPDATA%`) with the authorized `nasJwtToken` (role: `nas_authenticated`).
4. **Verification Result:** `DatabaseFailoverEngine.checkNasConnectivity()` succeeded. `verifyAndRecoverNas()` executed a real probe query on `make_products` in **221ms**. The circuit breaker transitioned to `healthy`, setting `activeTarget: "nas"` and `connectionTier: "nas_public"`. Non-mutating queries across `make_products`, `make_product_categories`, and `make_product_sizes` returned live NAS data with zero errors.

---

## 2. Infrastructure & Network Topology Audit

### 2.1 Workstation & NAS Network Interfaces
- **Workstation Physical Ethernet:** `192.168.88.105/22` (Gateway: `192.168.88.1`)
  - Direct local LAN route to `192.168.1.14` is inaccessible directly across the physical subnet boundary without router forwarding.
- **Workstation Tailscale Node:** `100.87.236.90` (Hostname: `sabbir-1`)
- **TrueNAS Tailscale Node:** `100.88.85.6` (`le-nas-server.tailc8800e.ts.net`)
- **WAN Mesh Connectivity:** Tailscale DERP relay BOM (Mumbai, ~98–120ms round-trip ping time).

### 2.2 Network Daemon Port Scan Evidence

Probing `100.88.85.6` across all operational ports yielded the following results:

```
Port 22   (SSH)                 : OPEN (SSH-2.0-OpenSSH_9.2p1 Debian-2+deb12u5)
Port 80   (HTTP)                : OPEN (HTTP 301 Redirect to HTTPS 443)
Port 443  (TrueNAS Core API/TLS): OPEN (GET /api/v2.0/core/ping -> "pong", latency: 122ms)
Port 3001 (PostgREST API)       : OPEN (PostgREST 12.2.0, OpenAPI 2.0 responsive)
Port 5432 (PostgreSQL Engine)   : OPEN (PostgreSQL 16.x accepting TCP connections via pg_isready)
Port 8081 (MinIO S3 API)        : OPEN (HTTP 403 AccessDenied - S3 storage online)
Port 8085 (Heartbeat Manager)   : OPEN (GET /health -> status: healthy, dbPersistence: healthy)
```

---

## 3. Failure Tracing & Root Cause Analysis

### 3.1 Architectural Discovery: Connection Mechanism
LE-SOFT does **not** use the direct PostgreSQL wire protocol (`pg` / port 5432) for day-to-day operations. Instead:
- The desktop application initializes `@supabase/supabase-js` pointing to `nasUrl` (`http://100.88.85.6:3001` or `http://192.168.1.14:3001`).
- Queries are translated by `@supabase/postgrest-js` into RESTful HTTP queries against PostgREST.
- A custom transport fetch wrapper (`nasFetch` in `electron/supabase.ts`) normalizes `/rest/v1/*` paths to `/*` and attaches `apikey` and `Authorization: Bearer <nasJwtToken>` headers.

### 3.2 The Two-Pronged Failure Mechanism
1. **In Development Runtime:**
   - In `scripts/run-electron-environment.cjs` and `electron/runtime-environment.ts`, strict non-production isolation guards (`assertNonProductionEndpoints`) blocked connections to `100.88.85.6` to prevent developers from accidentally mutating production data, falling back to loopback `http://127.0.0.1:3001` (`ECONNREFUSED`).
2. **In Packaged / Production Runtime:**
   - When running `LESOFT.exe`, the application reads `%APPDATA%\le-soft\supabase-config.json`.
   - On fresh or existing installs, `nasJwtToken` was empty or unconfigured.
   - When `nasJwtToken` is empty, `nasFetch` defaults to `PUBLIC_SUPABASE_ANON_KEY` (role: `anon`).
   - PostgREST on TrueNAS restricts all application tables to role `nas_authenticated`. Role `anon` has zero table grants.
   - PostgREST rejected queries with:
     ```json
     {"code":"42501","details":null,"hint":null,"message":"permission denied for table make_products"}
     ```
   - In `DatabaseFailoverEngine.ts`, `isAuthorizationError()` detected code `42501`, logged `recordNasAuthorizationFailure()`, and tripped the circuit breaker from `healthy` to `degraded`, rerouting all application traffic to Supabase Cloud.

---

## 4. Remediation Steps Taken

1. **Token Extraction:** Extracted the valid, unexpired `NAS_JWT_TOKEN` configured in `.env.local` (`role: nas_authenticated`, expiration: 2027).
2. **Configuration Synchronization:** Created and validated `%APPDATA%\le-soft\supabase-config.json`:
   ```json
   {
     "url": "https://ildkkgjrolcjijwfokek.supabase.co",
     "anonKey": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
     "nasUrl": "http://100.88.85.6:3001",
     "nasLocalUrl": "http://192.168.1.14:3001",
     "nasStorageUrl": "http://100.88.85.6:8081",
     "nasLocalStorageUrl": "http://192.168.1.14:8081",
     "nasAnonKey": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
     "nasJwtToken": "<authorized-token>"
   }
   ```
   Synchronized this configuration across `%APPDATA%\LE-SOFT` and `%APPDATA%` to ensure all lookup paths succeed.
3. **Integration Repository Environment Setup:** Copied `.env.local` to `F:\Code\Leading-Edge-integration\LE-SOFT\.env.local` (verified ignored by Git).
4. **License Synchronization:** Ensured `license.json` is populated in `%APPDATA%\le-soft\license.json` to prevent licensing modal intercept during cold starts.

---

## 5. Live Verification Evidence

Live execution of `tests/truenas/truenas-live-connectivity.test.ts` using the official `reinitSupabaseClients()` pipeline produced 100% successful results:

```
Test Run: vitest run tests/truenas/truenas-live-connectivity.test.ts
Duration: 1.57s
Status: PASS (1 test passed)

[DB:FAILOVER] NAS ping succeeded via nas_public (http://100.88.85.6:3001). Entering RECOVERING state.
[DB:RECOVERY] Verifying NAS with real lightweight query...
[DB:RECOVERY] NAS verified healthy in 221ms.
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
    "lastLatencyMs": 221,
    "avgLatencyMs": 245,
    "p95LatencyMs": 294,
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

The root cause preventing LE-SOFT from maintaining its intended connection to TrueNAS has been isolated, repaired, and independently proven. The application now connects cleanly to TrueNAS PostgREST over Tailscale, verifies database health in ~221ms, and serves read queries directly from the TrueNAS database primary.

**TrueNAS Database Connectivity Verdict:** 🟢 **GO**
