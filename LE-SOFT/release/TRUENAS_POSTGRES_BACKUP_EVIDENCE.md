# LE-SOFT 1.9.2 — TrueNAS Production Database Backup Evidence Report

**Initial Backup Date:** November 12, 2026 (23:23:02 +06:00 / 17:23:02 UTC)  
**Fresh Pre-Execution Backup Date:** November 13, 2026 (19:50:42 +06:00 / 05:50:42 TrueNAS System Time)  
**Host Environment:** TrueNAS SCALE (`le-nas-server` / `100.88.85.6` on Tailscale)  
**Target Container:** `lesoft-postgres` (Image: `postgres:16-alpine`, port `5432`)  
**Target Database:** `lesoft` (PostgreSQL 16.15)  
**Execution Context:** Pre-import production backups per Safety Gate 5.3 & Phase 2 Production Execution  
**Status:** 🟢 **PASSED & VERIFIED (BOTH BACKUPS INTACT & VALIDATED)**

---

## 1. Executive Summary

In compliance with **Safety Gate 5.3** and **Phase 2 of Authorized Production Execution**, two full native PostgreSQL logical database backups were executed directly on the live TrueNAS SCALE server hosting the LE-SOFT production database prior to catalog data insertion:

1. **Retained Initial Pre-Audit Backup (Nov 12, 2026):** `lesoft_production_backup_20261112_232257.dump` (`397,668` bytes, SHA-256: `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`), preserved unchanged on both TrueNAS and local release storage.
2. **Fresh Immediate Pre-Import Backup (Nov 13, 2026):** `lesoft_production_backup_20261113_055042.dump` (`397,667` bytes, SHA-256: `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10`), generated immediately before Phase 4 execution using `.tmp` atomic staging (`umask 077`, directory `chmod 700`, archive `chmod 600`), validated via `pg_restore --list`, and mirrored locally with a verified 100% SHA-256 match.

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
| **Pre-Import Product State** | 8 products, 8 categories (32 total rows across 7 tables) | Zero collisions with the 72 MAKE catalog product codes |
| **Disambiguated Container** | `ix-postgres-postgres-1` | Image `postgres:18.4-trixie` (TrueNAS internal catalog app; crash-looping on port 5432 collision; confirmed non-LE-SOFT) |

---

## 3. Dedicated Backup Storage Allocation

A dedicated backup directory was established on persistent host NVMe ZFS storage:
- **Host Path:** `/home/truenas_admin/backups/lesoft`
- **Underlying ZFS Pool:** `boot-pool/ROOT/25.10.7/home`
- **Available Storage:** `448 GB` available (1% pool capacity)
- **Permissions:** Restricted with `umask 077`, `chmod 700` (directory `truenas_admin:truenas_admin`), and `chmod 600` (all `.dump` and `.toc` files)

---

## 4. Backup Execution Details (Initial & Fresh Pre-Execution Backups)

Both backups were performed via Docker execution inside the live `lesoft-postgres` container:

```bash
umask 077 && chmod 700 /home/truenas_admin/backups/lesoft
docker exec -i lesoft-postgres pg_dump -U admin -d lesoft -F c -b -v < /dev/null > "${BACKUP_FILE}.tmp"
test -s "${BACKUP_FILE}.tmp" && mv "${BACKUP_FILE}.tmp" "${BACKUP_FILE}" && chmod 600 "${BACKUP_FILE}"
```

| Attribute | Retained Initial Backup (Nov 12) | Fresh Pre-Execution Backup (Nov 13 — Phase 2) |
|---|---|---|
| **Filename** | `lesoft_production_backup_20261112_232257.dump` | `lesoft_production_backup_20261113_055042.dump` |
| **TrueNAS Path** | `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` | `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump` |
| **File Size** | `397,668 bytes` | `397,667 bytes` |
| **Permissions** | `600 truenas_admin:truenas_admin` | `600 truenas_admin:truenas_admin` |
| **Format** | Custom PostgreSQL Archive (`-F c -b -v`) | Custom PostgreSQL Archive (`-F c -b -v`) |
| **`pg_dump` Exit Code** | `0` (Success) | `0` (Success) |
| **SHA-256 Checksum** | `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` | `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10` |

---

## 5. Archive Integrity Verification (`pg_restore --list`)

Each generated `.dump` archive was immediately validated against the PostgreSQL engine inside the container:

```bash
umask 077 && docker exec -i lesoft-postgres pg_restore --list < "${BACKUP_FILE}" > "${BACKUP_FILE}.toc"
chmod 600 "${BACKUP_FILE}.toc"
```

- **Exit Status:** `0` (Clean archive validation for both archives)
- **Total Archive Table-of-Contents (TOC) Lines / Entries:** **1,017 lines** (`1,013` numbered TOC entries + header metadata)
- **Distinction Between Archive TOC Entries and Database Objects:**
  In a PostgreSQL Custom Format (`-F c`) dump, `pg_restore --list` enumerates the archive's Table of Contents (TOC). Each TOC entry represents a discrete restorable archive segment rather than a 1:1 database table. A single relational entity encompasses multiple TOC items:
  1. Structural DDL (`TABLE`, `SCHEMA`, `TYPE`, `EXTENSION`)
  2. Data payloads (`TABLE DATA` segments for all tables)
  3. Sequences and sequence ownership bindings (`SEQUENCE`, `SEQUENCE OWNED BY`)
  4. Access Control Lists (`ACL` / role permissions)
  5. Constraints (`PRIMARY KEY`, `UNIQUE`, `FOREIGN KEY` constraints)
  6. Database functions and procedural triggers (`FUNCTION`, `TRIGGER`)
  7. Row-Level Security rules (`POLICY`, `ROW SECURITY`)
- **TOC Output Files (TrueNAS):**
  - `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.toc` (`66,296` bytes)
  - `/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump.toc` (`66,296` bytes, SHA-256: `ad099c1464efc8d473ca7e15d05039b271370ffaa62397397a1cc3318a22fa69`)

---

## 6. Cryptographic Hash, Mirror & Security Verification

Both backups and their table-of-contents files were mirrored to the local release directory (`F:\Code\Leading-Edge-integration\LE-SOFT\release\`) and cryptographically verified:

| File Location | Size (Bytes) | SHA-256 Checksum | Match Status |
|---|:---:|---|:---:|
| **TrueNAS Host (Nov 13 Fresh Backup):**<br>`/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261113_055042.dump` | 397,667 | `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10` | ✅ **AUTHORITATIVE** |
| **Local Mirror (Nov 13 Fresh Backup):**<br>`F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261113_055042.dump` | 397,667 | `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10` | ✅ **100% BYTE MATCH** |
| **TrueNAS & Local TOC (Nov 13):**<br>`release\lesoft_production_backup_20261113_055042.dump.toc` | 66,296 | `ad099c1464efc8d473ca7e15d05039b271370ffaa62397397a1cc3318a22fa69` | ✅ **100% BYTE MATCH** |
| **TrueNAS Host (Nov 12 Retained Backup):**<br>`/home/truenas_admin/backups/lesoft/lesoft_production_backup_20261112_232257.dump` | 397,668 | `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` | ✅ **RETAINED INTACT** |
| **Local Mirror (Nov 12 Retained Backup):**<br>`F:\Code\Leading-Edge-integration\LE-SOFT\release\lesoft_production_backup_20261112_232257.dump` | 397,668 | `59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e` | ✅ **100% BYTE MATCH** |

### 6.1 Backup Security Audit
- **Git Tracking Status:** Verified **UNTRACKED**. `git ls-files` returns 0 entries for all `.dump` and `.toc` files.
- **Git Ignore Rule:** Matched by `.gitignore:25:release/*` (`git check-ignore -v` verified).
- **Installer Package Isolation:** Electron-builder configuration in `package.json` specifies `"files": ["resource/**/*", "core/**/*"]`. The `release/` directory is the build destination, NOT a package source. Production dumps are not bundled into `LESOFT-Setup-1.9.2.exe` or any client binary.
- **Storage Protection:** Remote storage at `/home/truenas_admin/backups/lesoft` is protected by `chmod 700` (directory) and `chmod 600` (files). It is located entirely outside web server root paths and public shares.
- **Zero Secrets Exposure:** No passwords, connection strings, JWTs, or private database row contents are exposed in logs, commits, or reports.

---

## 7. Safety Gate 5.3 & Phase 2 Resolution

| Safety Gate Requirement | Compliance Status | Technical Evidence |
|---|:---:|---|
| Create fresh timestamped backup before Phase 4 execution | 🟢 **COMPLIANT** | `lesoft_production_backup_20261113_055042.dump` (`397,667` bytes, SHA-256 `77a6feeabb3f67f4bf43945f22f6caccff7921174a025bc01a8dddc63167bf10`) |
| Retain Nov 12 backup without overwriting | 🟢 **COMPLIANT** | `lesoft_production_backup_20261112_232257.dump` verified unchanged (`59977dbf282c83ce0c45bf8c9dd5f285165da70da69d98b29a4f338135286f9e`) |
| Verify backup with `pg_restore --list` | 🟢 **COMPLIANT** | Exit code 0, 1,017 TOC lines (`1,013` numbered entries) verified and saved |
| Mirror to local `release/` and confirm Git exclusion | 🟢 **COMPLIANT** | Local & remote SHA-256 identical; excluded by `.gitignore:25:release/*` |

**Verdict:** **Safety Gate 5.3 and Phase 2 Pre-Execution Backup are officially PASSED and SATISFIED.**
