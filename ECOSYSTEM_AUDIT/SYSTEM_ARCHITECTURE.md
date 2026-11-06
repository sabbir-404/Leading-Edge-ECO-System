# LE-SOFT Ecosystem — System Architecture & Component Map

**Document Path:** `ECOSYSTEM_AUDIT/SYSTEM_ARCHITECTURE.md`  
**Date:** November 6, 2026 (Updated with Phase 2.8 NAS Remediation, SMB Topology, RDP Architecture & Offsite Backup Engine)  
**Scope:** Desktop Client (Electron/React), Online Portal (WordPress/PHP), Public Website (WooCommerce), TrueNAS On-Premise Stack, SMB Shares (`Tallydata`, `sharedDrive`), Supabase Cloud, and Network Topology.  

---

## 1. High-Level Ecosystem Topology

The Leading Edge software ecosystem comprises three distinct user-facing software applications operating over a hybrid on-premise / cloud infrastructure:

```mermaid
flowchart TD
    subgraph Clients["User Interaction Tier"]
        Desktop["LE-SOFT Desktop Application<br/>(Windows & macOS)<br/>React 18 + Vite + Electron 28+<br/>Users: Designers, Accounts, Factory Managers, Superadmins"]
        PortalClient["Staff Web Portal<br/>(portal.leadingedge.com.bd)<br/>Single Page App (Vanilla JS / CSS)<br/>Users: Field Salesmen, Showroom Staff, External Designers"]
        PublicWeb["Leading Edge Public Store<br/>(leadingedge.com.bd)<br/>WordPress 6.x + WooCommerce<br/>Users: Public Retail Customers"]
        AccountingClient["TallyPrime Accounting Workstations<br/>(Release 1.1.3 + CRMModule.tcp + Leading Edge API.tcp)"]
    end

    subgraph EdgeTier["Edge & Security Tier"]
        CF_Portal["Cloudflare CDN & SSL<br/>portal.leadingedge.com.bd"]
        CF_Store["Cloudflare CDN & SSL<br/>leadingedge.com.bd"]
        CF_Tunnel_DB["Cloudflare Tunnel: db.lenas.me<br/>(Access Protected / mTLS)"]
        CF_Tunnel_Storage["Cloudflare Tunnel: storage.lenas.me<br/>(Access Protected / mTLS)"]
        OfficeRouter["Office Gateway Router (192.168.1.1)<br/>NAT / STUN Firewall<br/>Port Forward: UDP 41641 -> 192.168.1.14"]
        TailscaleMesh["Tailscale Encrypted Mesh<br/>(100.88.85.6 / 100.87.236.90)"]
    end

    subgraph OnPremiseNAS["Authoritative Primary Master Tier (TrueNAS SCALE @ 192.168.1.14 / 100.88.85.6)"]
        NasSMB["Samba SMB File Sharing (:445)<br/>Shares: Tallydata, tallyData01, sharedDrive<br/>Hourly ZFS Snapshots"]
        NasPostgREST["PostgREST v12.2.0 Container<br/>Port: 3001<br/>Roles: web_anon, nas_authenticated, nas_replicator"]
        NasPG["PostgreSQL Database Engine<br/>Port: 5432 / DB: lesoft<br/>PRIMARY Operational Master for ERP & MAKE Orders<br/>Two-Sided Fence: check_truenas_writer_fence()"]
        NasMinIO["MinIO Object Storage Container<br/>Port: 8081 (Console: 9001)<br/>Buckets: uploads, cad, products"]
        NasWorker["Pull Replication Worker Container<br/>(nas-pull-replication-worker.cjs)"]
    end

    subgraph OffsiteBackupTier["Offsite Disaster Recovery Tier"]
        BackupScript["Offsite Backup Engine<br/>(scripts/tally-offsite-backup.ps1)<br/>SHA-256 Manifest + 30-Day Retention"]
        BackupTarget[("Offsite Secondary Storage<br/>F:\Tally_Offsite_Backup")]
    end

    subgraph CloudBackend["Cloud Service Tier (Hostinger & Supabase)"]
        subgraph HostingerHost["Hostinger Cloud Server (cPanel/hPanel)"]
            StoreWP["Store WP Environment<br/>DocRoot: /public_html<br/>DB: le_store_db<br/>Plugins: WooCommerce, le-quotation-builder"]
            PortalWP["Portal WP Environment<br/>DocRoot: /domains/portal.leadingedge.com.bd/public_html<br/>DB: le_portal_db<br/>Plugins: le-portal-core, le-make-sales-portal"]
        end
        subgraph SupabaseCloud["Supabase Cloud (Project: ildkkgjrolcjijwfokek)"]
            SupaAuth["Supabase GoTrue Auth<br/>(Staff JWT Issuer)"]
            SupaPostgREST["Supabase PostgREST<br/>(Universal Mutation Fencing: check_single_writer_fence)"]
            SupaGateway["Edge Function: make-data-gateway<br/>(Failover Lease Evaluation: evaluateFailoverLease)"]
            SupaStorage["Supabase Storage S3 API<br/>Buckets: make-order-files, make-portal-files<br/>(Private, Role-Based RLS, 900s Expiry)"]
            SupaLeases["Cluster Lease & Hardened Recovery Registry<br/>(cluster_failover_leases,<br/>failover_recovery_records)"]
        end
    end

    %% In-Office Wire-Speed Access
    AccountingClient -->|1. In-Office Direct LAN SMB2 <0.5ms| NasSMB
    Desktop -->|1. Primary PostgREST via LAN/Tailscale| NasPostgREST
    Desktop -->|2. Primary S3 API :8081| NasMinIO
    Desktop -->|3. Fallback Cloudflare Tunnel| CF_Tunnel_DB
    Desktop -->|4. Cloud Staff Auth| SupaAuth
    Desktop -->|5. Fenced Cloud Fallback / Async Mirror| SupaGateway
    Desktop -->|6. Local Partition Buffer| DesktopLocalDB[("Local SQLite Outbox<br/>better-sqlite3")]

    PortalClient -->|HTTPS Session| CF_Portal
    CF_Portal --> PortalWP
    PortalWP -->|1. Primary PostgREST via Tunnel| CF_Tunnel_DB
    PortalWP -->|2. Primary S3 via Tunnel| CF_Tunnel_Storage
    PortalWP -->|3. Fenced Cloud Fallback| SupaGateway

    NasWorker -->|Pull Failover Mutations & Checkpoints| SupaPostgREST
    NasWorker -->|Pull Remote Files & Validate SHA-256| SupaStorage
    NasWorker -->|Idempotent Local Writes & Quarantining| NasPG
    NasWorker -->|Local Disk Write & SHA-256 Verify| NasMinIO

    NasSMB -->|Read-Only Non-Locking Replicate| BackupScript
    BackupScript --> BackupTarget
```

---

## 2. Two-Sided Symmetrical Authority & Privileged Fencing Protocol

### 2.1 The Privileged Bypass Problem & Symmetrical Resolution
- In Phase 2.3, the cloud database fence exempted `service_role`. In Phase 2.4, this blanket exemption was eliminated.
- **Universal Trigger (`20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql`):** Attached `check_single_writer_fence()` to all Make tables. When TrueNAS is active primary, all mutations are blocked on Supabase Cloud regardless of client role.
- **TrueNAS Symmetrical Trigger (`scripts/truenas-security-hardening.sql` Section 7.5):** TrueNAS enforces `check_truenas_writer_fence()`. Upon rebooting after an outage, TrueNAS boots into `RECOVERY_FENCED`. Ordinary staff writes (`nas_authenticated`) are rejected until recovery drain completes and an administrator promotes TrueNAS to `NORMAL_PRIMARY`.
- **DELETE Trigger Semantics:** Trigger functions return `OLD` on DELETE, `NEW` on INSERT/UPDATE, and `NULL` on TRUNCATE, preventing silent suppression of row deletions.
- **Transactional Row Locking:** Evaluated with `SELECT ... FOR SHARE` during business transactions and `UPDATE ... FOR UPDATE` during lease transitions, guaranteeing that in-flight business writes block lease takeovers.
- **Forward Mirror Continuity:** `public.ingest_truenas_mirror_record(...)` allows TrueNAS to push continuous mirror records to Cloud without tripping the single-writer fence.

---

## 3. TrueNAS Storage, SMB & Remote Access Architecture (Phase 2.8)

### 3.1 Network Topology & Workstation Classification
- **In-Office Subnet (`192.168.1.0/24`):**
  - Host `le-nas-server` static IP: `192.168.1.14`.
  - In-office PCs connect over wire-speed Gigabit switching with `<0.5ms` response time.
  - Shares mounted: `\\192.168.1.14\Tallydata` and `\\192.168.1.14\sharedDrive`.
- **Remote Subnets (e.g. `192.168.88.0/22`):**
  - Workstations outside the office connect via Tailscale encrypted mesh.
  - Edge Router Port Forward: UDP port `41641` forwarded to `192.168.1.14` to bypass DERP relays and achieve direct P2P WireGuard tunnels.

### 3.2 Tally ISAM Storage & Remote Desktop (RDP) Model
- **The Flat-File Impedance:** TallyPrime stores accounting records in raw ISAM tables (`.1800` files) using Windows SMB byte-range locking (`LockFileEx`). A single transaction requires thousands of sequential lock/write round-trips.
- **Prohibition:** Raw SMB mounting over WAN (`\\100.88.85.6\Tallydata`) is strictly prohibited. Latency (120ms+) and transient packet loss sever SMB sessions, resulting in aborted in-memory vouchers.
- **Office-Hosted RDP Solution:** Remote accountants connect via Tailscale to an in-office PC (`GeneralPC`). Tally executes locally on `GeneralPC` over the 1 Gbps LAN (`<0.5ms`). RDP streams only encrypted display frames (~80 Kbps), ensuring total transaction resilience if remote connectivity fluctuates.

---

## 4. Offsite Disaster Recovery Architecture

```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│                        TALLY OFFSITE DISASTER RECOVERY PIPELINE                         │
├─────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                         │
│   [ TRUENAS ZFS STORAGE ]                                                               │
│   /mnt/data_pool/Tallydata                                                              │
│          │                                                                              │
│          │ Non-destructive, read-only stream (FileAccess.Read, FileShare.ReadWrite)     │
│          │ Zero file locking impact on active in-office accountants                     │
│          ▼                                                                              │
│   [ OFFSITE BACKUP ENGINE (tally-offsite-backup.ps1) ]                                 │
│   Executes daily via scheduled task at 23:30.                                           │
│          │                                                                              │
│          ├─► 1. Copies all company directories (100000, 100111, ;;;;100011)             │
│          ├─► 2. Copies custom TDL binaries (CRMModule.tcp, Leading Edge API.tcp)        │
│          ├─► 3. Calculates SHA-256 hash for every copied file                           │
│          ├─► 4. Writes verifiable MANIFEST.json ledger                                  │
│          └─► 5. Prunes backup archives older than 30 days                               │
│          ▼                                                                              │
│   [ INDEPENDENT PHYSICAL DISK ]                                                         │
│   F:\Tally_Offsite_Backup\tally_backup_YYYYMMDD_HHMMSS\                                 │
│                                                                                         │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. Architectural Component & Version Matrix

| Subsystem | Component / Binary | Runtime / Framework | Active Branch / Commit | Test Status |
|---|---|---|---|:---:|
| **Desktop Client** | `LE-SOFT` | Electron 28 / Node 20 / React 18 | `feat/failover-uploads-buffer`<br/>`738c2233` | 🟢 1,109 Tests Pass |
| **Sales Portal** | `Dev-Leading-Edge` | PHP 8.2 / WordPress 6.x | `codex/portal-formal-design`<br/>`3b04f32ea` | 🟢 194 Tests Pass |
| **Local Database** | Desktop Cache / Outbox | SQLite 3 (better-sqlite3) | Bundled in LE-SOFT | 🟢 16 Tests Pass |
| **Primary Database** | TrueNAS PostgreSQL | PostgreSQL 16.x / PostgREST 12.2.0 | `le-nas-server` (`:5432`, `:3001`) | 🟢 104 Checks Pass |
| **Secondary Database**| Supabase Cloud | PostgreSQL 17.x / Kong / GoTrue | Project: `ildkkgjrolcjijwfokek` | 🟢 Staging Verified |
| **Accounting Engine** | TallyPrime | Release 1.1.3 (Build 3) + TDL | Local LAN SMB (`\\192.168.1.14\`) | 🟢 ZFS Snapshots OK |
| **Offsite Backup** | `tally-offsite-backup.ps1` | PowerShell 5.1 / 7.x | `LE-SOFT/scripts/` | 🟢 Dry-Run 80/80 Pass |
