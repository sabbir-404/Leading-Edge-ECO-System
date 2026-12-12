# TrueNAS Infrastructure Hardening & P0 Remediation Runbook

**Target Host:** TrueNAS SCALE (`100.88.85.6`, SSH user `truenas_admin`)  
**Inspection Evidence:** Read-only `phase1c5_live_audit_20261118_170145.txt` (`2026-11-18`) + SSH read-only check (`2026-11-20`, **no production mutations applied**)

---

## 1. Live System Telemetry, Container Ownership & Risk Register

| Subsystem / Container | Observed Live State (`phase1c5_live_audit_20261118_170145.txt`) | Severity | Required Operator Action |
|---|---|---|---|
| **PostgREST <-> NAS Storage JWT Keys (`Sec 2`)** | `verify-truenas-jwt-key-compatibility.py` & `run-truenas-jwt-key-check.ps1` verified offline (`3/3` Docker E2E PASS, PS 5.1 parse `0`); live TrueNAS execution not yet run | **P0 (`OPERATOR_VERIFICATION_PENDING`)** | Execute `run-truenas-jwt-key-check.ps1` from Tailscale workstation and confirm stdout is `JWT_SIGNING_KEYS_MATCH`. Stop (`NO-GO`) otherwise. |
| **Production PG Owner (`lesoft-postgres`)** | `postgres:16-alpine` (`Up 2 weeks`), `0.0.0.0:5432->5432/tcp`, bridge `lesoft-db-api_default`, volume `lesoft_postgres_data` (`/mnt/.ix-apps/docker/volumes/lesoft_postgres_data/_data`) | **Active Primary** | Preserve untouched; run fresh interactive Phase 1C.5 backup + verified off-NAS restore check before any DDL. |
| **PostgREST Container (`lesoft-db-api-lesoft-db-api-1`)** | `postgrest/postgrest:v12.2.0`, `0.0.0.0:3001->3000/tcp`, `Mounts=[]`, network `lesoft-db-api_default`, env `[PGRST_DB_ANON_ROLE, PGRST_JWT_SECRET, PGRST_DB_URI, PGRST_DB_SCHEMA]` currently connected as `admin` | **P0 (`PRODUCTION_CUTOVER_PENDING`)** | Inspect compose/app owner, recreate container with URL-encoded non-superuser `authenticator` URI + `PGRST_DB_ANON_ROLE=web_anon`, then reload schema via `SIGUSR1`. |
| **Crash-Looping `ix-postgres-postgres-1` (`Sec 1`)** | `postgres:18.4-trixie`, `RestartCount=20654`, `NetworkMode=host`, mount `/mnt/.ix-apps/app_mounts/postgres/data` (`35.6M`), paired with `ix-postgres-postgres_upgrade-1` & `ix-postgres-permissions-1`; binds `:5432` conflict | **High (Authorized Window)** | Inspect -> verify non-use -> confirm `lesoft-postgres` healthy -> **STOP `ix-postgres` FIRST** via TrueNAS `midclt`/UI -> verify quiet -> archive `/mnt/.ix-apps/app_mounts/postgres/data` + SHA-256 verify (**never delete dataset**). |
| **NAS Pull Worker (`lesoft-nas-pull-worker`) (`Sec 6`)** | `node:20-alpine` bind-mounting host `/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs -> /app/nas-pull-replication-worker.cjs:ro` + `/mnt/data_pool/lesoft/lesoft-storage/uploads -> /data/uploads` | **High (Pricing Patch Ready)** | Deploy updated script [`scripts/nas-pull-replication-worker.cjs`](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/nas-pull-replication-worker.cjs) (`PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch`), recreate container cleanly, and verify SHA-256 inside container. |
| **Memory & Swap Pressure** | `7.6Gi` RAM total, `7.0Gi` used, `418Mi` free, **`616Mi` available**, **`Swap: 0B`** | **High** | Stop `ix-postgres` crash loop, bound Docker/`zfs_arc_max`, plan RAM expansion (`>= 16Gi–32Gi`). |
| **`data_pool` Unmirrored Stripe** | `2x` single-disk striped vdevs (`1.81T` capacity / `421G` used) | **Critical Availability** | Maintain tested off-NAS encrypted backups; migrate to mirrored vdevs during storage maintenance. |
| **UPS Protection (`NUT`) & `backup_pool`** | `nut-server`, `nut-monitor`, `nut-driver` **`inactive`**; single `460G` `backup_pool` (`49.9G` free) in same chassis | **High** | Enable NUT UPS monitoring and copy `/mnt/backup_pool/lesoft/` dumps + encrypted uploads off-NAS daily. |

---

## 2. P0 Operator Verification — Effective JWT Signing-Key Compatibility

Execute from an authorized Windows workstation with Tailscale SSH to `truenas_admin@100.88.85.6`:

```powershell
Set-Location "F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT"
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\run-truenas-jwt-key-check.ps1
```

- `run-truenas-jwt-key-check.ps1` SHA-256: `32C65947FA524B7942112CEA1549436324FC24F7586F808C295C0244816B0E75`
- `verify-truenas-jwt-key-compatibility.py` SHA-256: `C108FC731DCA10F5AE68B5C5CEA72E86950C39430C34509A4D5896BFD877B351`
- Prints strictly one keyword to stdout without exposing secrets, Base64 payloads, hashes, key lengths, or JWTs:
  - `JWT_SIGNING_KEYS_MATCH` -> proceed.
  - `JWT_SIGNING_KEYS_MISMATCH` or `JWT_SIGNING_KEY_UNAVAILABLE` -> **STOP (`NO-GO`)** immediately and reconcile keys on TrueNAS before issuing any token.

---

## 3. Remediating Crash-Looping `ix-postgres` (Authorized Maintenance Window Only)

**Mandatory Order Guardrail:** **Stop `ix-postgres` FIRST, confirm it remains stopped, and THEN archive `/mnt/.ix-apps/app_mounts/postgres/data`. Never delete the application dataset or its data.**

```bash
# Step A: Inspect application identity, dependencies, and confirm non-use
sudo midclt call app.get_instance ix-postgres
docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
docker logs --tail 20 ix-postgres-postgres-1
sudo du -sh /mnt/.ix-apps/app_mounts/postgres/data /mnt/.ix-apps/docker/volumes/lesoft_postgres_data/_data
sudo ss -ltnp | grep 5432

# Step B: Confirm authoritative production lesoft-postgres container & database are healthy
docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' lesoft-postgres
docker exec lesoft-postgres pg_isready -U admin -d lesoft
docker exec lesoft-postgres psql -U admin -d lesoft -At -c "SELECT current_database() || '|' || current_user || '|' || substring(version() from 'PostgreSQL [0-9]+\.[0-9]+');"

# Step C: Stop ix-postgres using the supported TrueNAS SCALE mechanism (or TrueNAS UI -> Apps -> ix-postgres -> Stop)
sudo midclt call app.stop ix-postgres

# Step D: Verify it remains stopped & quiet while lesoft-postgres stays healthy
sudo midclt call app.query '[["id","=","ix-postgres"]]'
sleep 5
docker ps -a --filter name=ix-postgres --format 'table {{.Names}}\t{{.Status}}'
docker exec lesoft-postgres pg_isready -U admin -d lesoft

# Step E: Archive the now-static directory & verify SHA-256 integrity (confirm >= 1G free on /mnt/backup_pool first)
df -h /mnt/backup_pool
TS=$(date +%Y%m%d_%H%M%S)
ARCH="/mnt/backup_pool/lesoft/ix_postgres_prestop_${TS}.tar.gz"
sudo tar -czf "${ARCH}" -C /mnt/.ix-apps/app_mounts/postgres data
sha256sum "${ARCH}" | sudo tee "${ARCH}.sha256"
sha256sum -c "${ARCH}.sha256"
sudo tar -tzf "${ARCH}" | head -n 20
```

- **Restoration / Application Recovery (Never Delete Dataset):** The original dataset and mount `/mnt/.ix-apps/app_mounts/postgres/data` remain intact and un-deleted, and `${ARCH}` holds a checksum-verified cold archive. To inspect offline contents safely without touching `/mnt/.ix-apps`, extract `${ARCH}` into an isolated `/tmp/ix_pg_inspect/` folder. Only restart the app via `sudo midclt call app.start ix-postgres` if you intentionally relocate its host port off `:5432` first so it cannot contend with `lesoft-postgres`.

---

## 4. NAS Pull-Worker Bind-Mount Deployment (`lesoft-nas-pull-worker`)

- Production `lesoft-nas-pull-worker` runs stock `node:20-alpine` and executes host-mounted `/mnt/data_pool/lesoft/nas-pull-replication-worker.cjs` (`:ro`). **Restarting the container without updating that host file leaves the old unpatched code running.**
- Before cutover:
  1. Transfer reviewed `scripts/nas-pull-replication-worker.cjs` (`172,071` B, SHA-256 `D4F350CEEC902FA6EA3D5301A4FA71F0E4D355090E0EAF0A1729C064412E2F43`) to `/tmp/nas-pull-replication-worker.cjs.new`.
  2. Verify `sha256sum /tmp/nas-pull-replication-worker.cjs.new` matches `d4f350ce...` AND `PROPOSED_NAS_PULL_WORKER_PRICING_FIX.patch` matches `A5A45CDE3E4977361C117E0E5F73F5189B3A98FEBCFD0EE2527A764FE63B1C77`.
  3. Preserve prior script (`cp -p /mnt/data_pool/lesoft/nas-pull-replication-worker.cjs /mnt/backup_pool/lesoft/nas-pull-replication-worker.cjs.bak_<ts>`), atomically install the new file (`chmod 644`), recreate/restart container, and verify inside the running container:
     `docker exec lesoft-nas-pull-worker sha256sum /app/nas-pull-replication-worker.cjs` equals `d4f350ce...`.
  4. Verify one pull cycle (`--once` or logs) preserves `NULL` vs explicit `0` prices.

---

## 5. Off-NAS Backup & Independent Tested Restore Requirement

1. Replicate fresh `/mnt/backup_pool/lesoft/` dumps (`.dump`, `.dump.toc`, `globals.sql`, `MANIFEST_<ts>.sha256`) and encrypted `/mnt/data_pool/lesoft/lesoft-storage/uploads` off-NAS to encrypted external/cloud storage.
2. Verify off-NAS SHA-256 digests (`MANIFEST_<ts>.sha256`) and run an isolated Docker `postgres:16-alpine` `pg_restore` test before every production maintenance window.
