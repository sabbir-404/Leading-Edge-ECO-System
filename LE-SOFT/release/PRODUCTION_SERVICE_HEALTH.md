# Production Service Health Snapshot — LE-SOFT Ecosystem

**Snapshot Baseline:** `2026-11-21` read-only probe + `2026-11-25 / 2026-11-26` reconciled infra notes *(see [INFRASTRUCTURE_REQUIREMENTS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/INFRASTRUCTURE_REQUIREMENTS.md) & [REMAINING_BLOCKERS.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/REMAINING_BLOCKERS.md))*  
**Observability Mode:** Non-destructive read-only HTTP, SSH (`truenas_admin`, `u844765482`), WP-CLI, live key-parity check (`JWT_SIGNING_KEYS_MATCH`), and Nov 25 backup `20261125_104018` verification

---

## 1. Live Service Endpoint & Host Health

| Service / Endpoint | Observed Status | Latency | Notes |
|---|---:|---:|---|
| **TrueNAS Host (`100.88.85.6` / Tailscale SSH)** | **UP** | SSH OK | Uptime `16 days, 20:09`, load `0.26, 0.25, 0.15`; RAM **`7.6Gi` total / `543Mi` available / `0B` swap**; `data_pool` `1.4T` free (`1%`); `backup_pool` `396G` free (`1%`) |
| **TrueNAS PostgREST (`http://100.88.85.6:3001/`)** | **HTTP `200`** | `885 ms` | `PostgREST v12.2.0` (`55` OpenAPI paths visible; pre-`007` / pre-`authenticator` lockdown) |
| **TrueNAS Encrypted Storage (`http://100.88.85.6:8081/health`)** | **HTTP `200`** | `249 ms` | `protectedStorage: true`, `encryption: "AES-256-GCM"`; running Oct 23 `nas-storage-server.js` (`12,465` B; already checks `X-Subfolder`, lacks repo `415`/magic-byte/SVG-CSP hardening) |
| **TrueNAS Pull Worker (`http://100.88.85.6:8085/health`)** | **HTTP `200`** | `216 ms` | Running Oct 22 `nas-pull-replication-worker.cjs` (`158,221` B; lacks repo `DEFAULT NULL` / `preserveNullablePrice(0)` pricing fix) |
| **Cloudflare Tunnel DB (`https://db.lenas.me`)** | **HTTP `200`** | — | Verified from Hostinger WP (`make_product_colors?select=id&limit=1` -> `[{"id":33}]`; `/le-make/v1/system-status` `nas_online: true`) |
| **Cloudflare Tunnel Storage (`https://storage.lenas.me/health`)** | **HTTP `403` (DEGRADED)** | — | **Cloudflare Access `403 Forbidden`** from both direct client and Hostinger (`App AUD: f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77`) even with `CF-Access-Client-Id`/`Secret` headers |
| **Supabase Cloud (`https://ildkkgjrolcjijwfokek.supabase.co`)** | **HTTP `402` (RESTRICTED)** | — | Hostinger query returned **`HTTP 402` (`exceed_egress_quota`)**; `/rest/v1/` returned `401`; CLI `projects list` fails without `SUPABASE_ACCESS_TOKEN` |
| **WordPress Production (`https://portal.leadingedge.com.bd/`)** | **HTTP `200`** | `2145 ms` | `WP 7.1.5`, `PHP 8.3.37`, `Server: cloudflare`; `/login/` `200`, `/quotation-builder/` `302 -> /login/`, `/make/` `302 -> /login/` |
| **Requested Typo Hostname (`https://portal.leadinged.ge.com.bd/`)** | **DNS `NXDOMAIN`** | `11 ms` | Not resolved; authoritative portal hostname is `portal.leadingedge.com.bd` |

---

## 2. Live WordPress Integration Queue & Config Observations

- **Pending Sync Queues (`portal.leadingedge.com.bd`):** `le_make_pending_orders_to_supabase` has **`1`** queued order (`MAKE-2026-319385`), `le_make_pending_file_transfers` has **`2`** items (`has_local=0`, `has_sb=0`).
- **WP Secrets Posture:** `le_make_nas_jwt_token` (`len=263`) is `enc:v1:` encrypted; `le_make_cf_client_secret` (`len=54`) is currently stored unencrypted in `wp_options`; `le_make_supabase_service_key` is empty (`len=0`).
- **Quotation Role Capability Observation (`class-software-identity.php`):** Synced salespersons (`akib`, `mohim`, `tanveer`) have `edit_posts=true` and `publish_posts=true`, enabling frontend `/quotation-builder/` saving & summary visibility checkbox toggles (`le_show_*`), while `edit_published_posts` override is `false` (`user_can('edit_post', $published_quote_id) === false`).

---

## 3. Infrastructure Risks Preserved (`BLK-07` / `BLK-06`)

- Low TrueNAS headroom (`543–616 MiB` available of `7.6 GiB` RAM, `0 B` swap) exacerbated while crash-looping `ix-postgres` (`postgres:18.4-trixie`, prior audit `RestartCount=20654`) remains active on `:5432`.
- `data_pool` is an **unmirrored stripe (`2x` vdevs)** (`1.81 TiB` total) and `backup_pool` (`460 GiB`) sits in the same chassis; **`NUT` UPS services (`nut-server`, `nut-monitor`, `nut-driver`) are inactive**, requiring continued scheduled off-NAS backups ([tally-offsite-backup.ps1](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/scripts/tally-offsite-backup.ps1)), UPS activation, and planned RAM/mirror upgrade.
- Live JWT signing-key parity (`JWT_SIGNING_KEYS_MATCH`) and Nov 25 backup `20261125_104018` (`OFF_NAS_RESTORE_VERIFIED=1`) are confirmed; target host remains **`https://portal.leadingedge.com.bd`** (never typo `portal.leadinged.ge.com.bd`, `NXDOMAIN`).
