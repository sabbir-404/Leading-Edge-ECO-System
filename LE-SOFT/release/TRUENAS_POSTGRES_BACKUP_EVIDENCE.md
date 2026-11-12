# LE-SOFT 1.9.2 — TrueNAS Production Database Backup Evidence Report

**Execution Date:** November 12, 2026 (23:23:02 +06:00 / 17:23:02 UTC)  
**Host Environment:** TrueNAS SCALE (`le-nas-server` / `100.88.85.6` on Tailscale)  
**Target Container:** `lesoft-postgres` (Image: `postgres:16-alpine`, port `5432`)  
**Target Database:** `lesoft` (PostgreSQL 16.15)  
**Execution Context:** Pre-import production backup per Safety Gate 5.3  
**Status:** 🟢 **PASSED & VERIFIED (GO FOR AUDIT REVIEW)**

---

## 1. Executive Summary

In compliance with **Safety Gate 5.3**, a full native PostgreSQL logical database backup was successfully executed directly on the live TrueNAS SCALE server hosting the LE-SOFT production database prior to any catalog data insertion.

The backup was generated using native `pg_dump` in Custom Archive format (`-F c -b -v`), written to persistent host NVMe storage, cryptographically hashed via SHA-256, verified with `pg_restore --list` (cataloging 1,017 archive TOC entries with zero errors), and mirrored to the local release directory with byte-for-byte fidelity.

---

## 2. Infrastructure & Container Topology Verification

| Component | Identifier / Value | Verification Detail |
|---|---|---|
| **Host System** | TrueNAS SCALE (`le-nas-server`) | Linux kernel `6.12.105-production+truenas` (x86_64) |
| **Network Path** | `100.88.85.6:22` (Tailscale Mesh) | Host key `ssh-ed25519 SHA256:zWdVK4OUxHKePANdg4FqiTla43P9Ctz/mV3NqmvloMc` |
| **SSH User** | `truenas_admin` | `uid=950 gid=950 groups=950,544(builtin_administrators)` |
| **PostgREST Container** | `lesoft-db-api-lesoft-db-api-1` | Image `postgrest/postgrest:v12.2.0`, port `3001->3000` |
| **PostgREST Target URI** | `postgres://[REDACTED]:[REDACTED]@host.docker.internal:5432/lesoft` | Explicitly routes desktop client traffic to `lesoft-postgres` |
| **Target Database Container** | `lesoft-postgres` | Image `postgres:16-alpine`, container ID `3df7054d58aa`, port `0.0.0.0:5432->5432/tcp` |
| **Database Superuser** | `admin` | Environment `POSTGRES_DB=lesoft`, `POSTGRES_USER=admin` |
| **PostgreSQL Version** | `PostgreSQL 16.15` | Compiled by gcc (Alpine 15.2.0), 64-bit |
| **Database Size** | `14 MB` | Pre-import baseline |
| **Pre-Import Product State** | 8 products, 8 categories | Zero collisions with the 72 MAKE catalog product codes |
| **Disambiguated Container** | `ix-postgres-postgres-1` | Image `postgres:18.4-trixie` (TrueNAS internal catalog app; crash-looping on port 5432 collision; confirmed non-LE-SOFT) |

---

## 3. Dedicated Backup Storage Allocation

A dedicated backup directory was established on persistent host NVMe ZFS storage:
- **Host Path:** `/home/truenas_admin/backups/lesoft`
- **Underlying ZFS Pool:** `boot-pool/ROOT/25.10.7/home`
- **Available Storage:** `448 GB` available (384 KB used, 1% pool capacity)
- **Permissions:** Restricted with `chmod 700` (directory) and `chmod 600` (dump file)

---

## 4. Backup Execution Details

The backup was performed via Docker execution inside the live `lesoft-postgres` container:

```bash
docker exec -i lesoft-postgres pg_dump -U admin -d lesoft -F c -b -v
```

- **Output File (TrueNAS):** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump`
- **Creation Timestamp:** `2026-11-12T17:23:02Z` (UTC) / `2026-11-12 23:23:02 +06:00` (Local)
- **File Size:** `397,668 bytes` (~388.3 KiB)
- **Format:** Custom PostgreSQL Archive with Blobs (`-F c -b -v`)
- **`pg_dump` Exit Status:** `0` (Success, no errors)

---

## 5. Archive Integrity Verification (`pg_restore --list`)

The generated `.dump` archive was immediately validated against the PostgreSQL engine inside the container:

```bash
docker exec -i lesoft-postgres pg_restore --list < /home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump
```

- **Exit Status:** `0` (Clean archive validation)
- **Total Archive Table-of-Contents (TOC) Entries:** **1,017 entries**
- **Distinction Between Archive TOC Entries and Database Objects:**
  In a PostgreSQL Custom Format (`-F c`) dump, `pg_restore --list` enumerates the archive's Table of Contents (TOC). Each TOC entry represents a discrete restorable archive segment rather than a 1:1 database table. A single relational entity encompasses multiple TOC items:
  1. Structural DDL (`TABLE`, `SCHEMA`, `TYPE`, `EXTENSION`)
  2. Data payloads (`TABLE DATA` segments for all tables)
  3. Sequences and sequence ownership bindings (`SEQUENCE`, `SEQUENCE OWNED BY`)
  4. Access Control Lists (`ACL` / role permissions)
  5. Constraints (`PRIMARY KEY`, `UNIQUE`, `FOREIGN KEY` constraints)
  6. Database functions and procedural triggers (`FUNCTION`, `TRIGGER`)
  7. Row-Level Security rules (`POLICY`, `ROW SECURITY`)
- **Verified Archive Breakdown:**
  - **Schemas (2):** `extensions`, `le_portal_private`
  - **Extensions (2):** `pgcrypto`, `uuid-ossp`
  - **Tables:** All 20 MAKE tables (`make_products`, `make_product_categories`, `make_product_sizes`, `make_product_category_links`, `make_product_size_links`, `make_product_specification_links`, `make_orders`, etc.) and system tables (`app_license`, `audit_logs`, `auth_throttle`, etc.)
  - **Table Data Segments:** Complete table data for all populated production relations
  - **Sequences:** 18 sequence objects
  - **Functions & Triggers:** Category sync triggers (`trg_sync_make_product_category`, `trg_sync_make_product_category_rename`), UUID generators, quote generators
  - **Foreign Key Constraints:** 38 relational constraints fully intact
  - **Security Policies & RLS:** Row-level security policies (`Allow all access to make_product_categories`, etc.)
- **TOC Output File (TrueNAS):** `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.toc` (66,296 bytes)

---

## 6. Cryptographic Hash, Mirror & Security Verification

Both the binary dump and its table of contents were mirrored to the local release directory and cryptographically verified:

| File Location | Size (Bytes) | SHA-256 Checksum | Match Status |
|---|:---:|---|:---:|
| **TrueNAS Host:**<br>`/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` | 397,668 | `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` | ✅ **AUTHORITATIVE** |
| **Local Release Mirror:**<br>`F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261112_232257.dump` | 397,668 | `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` | ✅ **100% BYTE MATCH** |
| **Local TOC Mirror:**<br>`F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261112_232257.toc` | 66,296 | `b7837bc21eb837a7b8e11a37c3ee3b2164d505972740bc4042898b9e67d26eb1` | ✅ **1,017 ENTRIES** |

### 6.1 Backup Security Audit
- **Git Tracking Status:** Verified **UNTRACKED**. `git ls-files` returns 0 entries for `.dump` and `.toc`.
- **Git Ignore Rule:** Matched by `.gitignore:25:release/*`.
- **Commit History Check:** Confirmed **NOT INCLUDED** in commit `a53c192` or any Git commit.
- **Installer Package Isolation:** Electron-builder configuration in `package.json` specifies `"files": ["resource/**/*", "core/**/*"]`. The `release/` directory is the build destination, NOT a package source. The production dump is not bundled into `LESOFT-Setup-1.9.2.exe` or any client binary.
- **Storage Protection:** Remote storage at `/home/truenas_admin/backups/lesoft` is protected by `chmod 700` (directory) and `chmod 600` (files). It is located entirely outside web server root paths and public shares.
- **Zero Secrets Exposure:** No passwords, connection strings, JWTs, or private database row contents are exposed in logs, commits, or reports.

---

## 7. Safety Gate 5.3 Resolution

| Safety Gate Requirement | Compliance Status | Technical Evidence |
|---|:---:|---|
| Take full database backup of target database BEFORE writing any rows | 🟢 **COMPLIANT** | Backup created on TrueNAS at `2026-11-12T17:23:02Z` |
| Document backup filename and SHA-256 | 🟢 **COMPLIANT** | Filename: `lesoft_production_backup_20261112_232257.dump`<br>SHA-256: `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` |
| Verify backup with `pg_restore -l` | 🟢 **COMPLIANT** | Exit code 0, 1,017 TOC entries verified and saved |
| Halt mutation writes until verified pre-import backup is established | 🟢 **COMPLIANT** | 0 live catalog rows inserted. Live database remains pristine. |

**Verdict:** **Safety Gate 5.3 is officially CLEARED and SATISFIED.**  
Per instructions, the import operation is currently paused pending explicit user review and authorization.

