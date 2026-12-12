# Infrastructure Requirements & Risks — LE-SOFT ERP Ecosystem (`1.9.2-rc.1`)

**Reconciled Date:** `2026-11-25` (`Asia/Dhaka` / UTC+06:00)  
**Target Verdict:** **`PRODUCTION_CUTOVER_PENDING`**

---

## 1. TrueNAS SCALE Primary Server (`100.88.85.6` over Tailscale) — Infrastructure Risks (`BLK-07`, `BLK-01`, `BLK-10`)

| Resource / Service | Observed State / Requirement | Preserved Risk & Mitigation / Constraint |
|---|---|---|
| **SSH & Privilege Access** | `truenas_admin@100.88.85.6` (`id_ed25519_truenas`), root Docker/app/backup ops require interactive `sudo` | Keep interactive TTY auth (`ssh -tt`); never store `sudo` passwords or pass `sudo -S` (`BLK-01`) |
| **Physical Memory & Swap (`BLK-07`)** | **`7.6 GiB` physical RAM** (`543–616 MiB` available prior to stopping `ix-postgres`), **`0 B` swap** | Stop crash-looping `ix-postgres` (`Session 2`), bound `zfs_arc_max`, plan RAM upgrade (`>= 16–32 GiB`) |
| **Storage Pool & Backup Redundancy (`BLK-07`)** | **`data_pool`: `2x` unmirrored striped vdevs** (`1.81 TiB` / `421 GiB` used); **`backup_pool`: single `460 GiB` pool** (`49.9 GiB` free) inside **same chassis** | Single-disk failure exposure on striped pool & co-located backup pool: maintain automated encrypted off-NAS replication ([tally-offsite-backup.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/tally-offsite-backup.ps1)) and plan migration to mirrored vdevs |
| **UPS Protection (`NUT`, `BLK-07`)** | `nut-server`, `nut-monitor`, `nut-driver` currently **`inactive`** | Enable NUT UPS shutdown protection to avoid PostgreSQL WAL / striped ZFS pool corruption on power loss |
| **Primary DB Container** | `lesoft-postgres` (`postgres:16-alpine`, PG `16.15`, `0.0.0.0:5432->5432/tcp`, volume `lesoft_postgres_data`) | Authoritative ERP database (`lesoft`, owner role `admin`) |
| **Conflicting App (`ix-postgres`, `BLK-01` / `BLK-07`)** | `ix-postgres-postgres-1` (`postgres:18.4-trixie`, crash-looping `RestartCount=20654`, competing on `:5432`, mount `/mnt/.ix-apps/app_mounts/postgres/data`) | Stop first via `sudo midclt call app.stop ix-postgres`, poll `STOPPED`, archive cold data dir, **never delete dataset** |
| **PostgREST Gateway (`BLK-01`)** | `lesoft-db-api-lesoft-db-api-1` (`postgrest/postgrest:v12.2.0`, `0.0.0.0:3001->3000/tcp`) | Update config & **recreate container** with URL-encoded non-superuser `authenticator` URI + `PGRST_DB_ANON_ROLE=web_anon` + `PGRST_DB_SCHEMA=public` (remember `SIGUSR1` updates schema cache ONLY, not env vars) |
| **Encrypted Storage Server (`BLK-10`)** | `lesoft-storage-lesoft-storage-1` running `nas-storage-server.js` (live Oct 23 `12,465` B -> target `6DE56F7E...` `17,456` B) | AES-256-GCM (`LEF1`), Bearer `nas_authenticated` JWT parity with PostgREST, full `<=5 MB` `.svg` XSS scan, drive-prefix/control-char guards |
| **Pull Replication Worker (`BLK-10`)** | `lesoft-nas-pull-worker` (`node:20-alpine` bind-mounting `/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs`) | Deploy `D4F350CE...` (`172,071` B, `preserveNullablePrice`) & verify in-container `sha256sum` |
| **Cloud Push Daemon (`BLK-02`)** | `truenas-cloud-sync-daemon` (`scripts/truenas-to-supabase-sync-daemon.cjs`, `EADC32EA...`) | Requires `0600` TrueNAS env (`TRUENAS_PG_*`, `CLOUD_AUTH_SYNC_FUNCTION_URL`, `CLOUD_SYNC_INTERNAL_SECRET`, `SUPABASE_ANON_KEY`) |

---

## 2. Cloudflare Zero Trust Tunnel & Access Policies (`BLK-03`)

- **`https://db.lenas.me`** -> routes to `lesoft-db-api-lesoft-db-api-1` (`:3001`), configured with Service Auth permitting WordPress (`le_make_cf_client_id`).
- **`https://storage.lenas.me`** -> routes to `lesoft-storage-lesoft-storage-1` (`:8081`). **Open Blocker (`BLK-03`):** Currently returns **`HTTP 403 Cloudflare Access Forbidden`** (`AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`). Add matching **Service Auth** policy for `le_make_cf_client_id`; **never disable Access or expose storage publicly**.

---

## 3. Supabase Cloud (`ildkkgjrolcjijwfokek`, `BLK-02`)

- **Targeted Ref:** `ildkkgjrolcjijwfokek` (`https://ildkkgjrolcjijwfokek.supabase.co`). **Strict safety boundary: NEVER access, deploy to, or mutate `qqbmenzwhbdzliuzdbqk`.**
- **Billing / Quota (`BLK-02`):** Clear active **`402 exceed_egress_quota`** restriction and provide CLI `SUPABASE_ACCESS_TOKEN`.
- **Edge Function & Secrets:** Configure `CLOUD_SYNC_INTERNAL_SECRET` via `supabase secrets set` and deploy `cloud-staff-admin-sync` (`0EFE30B0...`). Zero `service_role` keys exist on desktop or WordPress.

---

## 4. Hostinger WordPress Sales Portal (`portal.leadingedge.com.bd`, `BLK-04`, `BLK-06`)

- **Authoritative URL:** `https://portal.leadingedge.com.bd` *(typo `portal.leadinged.ge.com.bd` returns DNS `NXDOMAIN` — never configure or use).*
- **Host:** SSH `u844765482@82.112.228.8` port `65002` (`WP 7.1.5`, `PHP 8.3.37`, LiteSpeed Cache). Static `AUTH_SALT`/`SECURE_AUTH_SALT` constants in `wp-config.php` are required for deterministic `enc:v1:` option decryption.

---

## 5. Operator & Pilot Windows Workstations (`BLK-05`, `BLK-08`, `BLK-09`)

- **Docker Desktop Reliability (`BLK-08`):** Windows per-user `Docker Desktop.exe` does not remain resident across post-reboot non-daemon shells; operator must start Docker Desktop in the interactive Windows desktop session before running local PG suites or `-Phase Backup` / `-Phase VerifyBackupRestore`.
- **Signing & Credential Isolation (`BLK-05`, `BLK-09`):** `LESOFT-Setup-1.9.2-RC1.exe` (`3EED9FE9...`) is **`NotSigned`** (`CODE_SIGNING_CERT_COUNT=0`). Fleet deployment requires Authenticode signing + RFC 3161 timestamping and clearing the disposable Windows VM installer lifecycle acceptance gap (`BLK-09`). Packaged `1.9.2-rc.1` uses `userData` = `%APPDATA%\le-soft` (retaining legacy fallback reading `%APPDATA%\LESOFT`) and Chromium `safeStorage` (`DPAPI v10`).
