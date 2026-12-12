# External Cloud Service Prerequisites Checklist (`BLK-02` & `BLK-03`)

- **Date:** 2026-11-27
- **Blockers Covered:** `BLK-02` (Supabase Billing, Secrets & Cloud Sync) and `BLK-03` (Cloudflare Zero Trust Service Auth for `storage.lenas.me`)
- **Authorization Constraint:** **Do NOT mutate live Supabase or live Cloudflare configuration from this workstation prior to approved maintenance.**

> [!CAUTION]
> **Critical Project Boundary:**
> - Target LE-SOFT Supabase project ONLY: **`ildkkgjrolcjijwfokek`**.
> - **NEVER touch, query, modify, or bill-adjust project `qqbmenzwhbdzliuzdbqk`.**

---

## 1. `BLK-02` — Supabase Cloud Prerequisites (`ildkkgjrolcjijwfokek` ONLY)

- **Current Status:** **`BLOCKED`** *(Desktop source verified: zero `service_role` JWTs bundled; `cloud-staff-admin-sync` & `truenas-to-supabase-sync-daemon.cjs` verified in isolated E2E even while Cloud returns HTTP `402`)*

### Pre-Deployment Operator Checklist

| # | Check / External Action | Verification / Approval Gate | Status |
|---|---|---|---|
| **S-1** | **Clear `HTTP 402 exceed_egress_quota` & Billing Status** | Log into Supabase Dashboard for **`ildkkgjrolcjijwfokek`** (**never `qqbmenzwhbdzliuzdbqk`**). Confirm active billing plan, resolved invoice, and HTTP `200` on REST health query (no `402` quota block). | **PENDING OPERATOR** |
| **S-2** | **Verify Approved Secret Management Inputs** | Confirm operator session holds `SUPABASE_ACCESS_TOKEN` (CLI auth) plus high-entropy `CLOUD_SYNC_INTERNAL_SECRET` (`openssl rand -hex 32`), `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY`, and `SUPABASE_REPLICATION_KEY` in secret manager (never committed to repo or CLI logs). | **PENDING OPERATOR** |
| **S-3** | **Confirm Local Edge Artifact Digests Match Manifest** | Confirm `supabase/functions/cloud-staff-admin-sync/index.ts` (`0efe30b083ba88652e5519f1a438bf2821d3c65567de3e744605715de7d6ece9`), `_shared/cloud-staff-admin-sync-core.ts` (`9a43e125aa0550be46e00e4f79486d1443be964b0bb8afc2f0f513012aa2120d`), and `scripts/truenas-to-supabase-sync-daemon.cjs` (`eadc32ea4acbdf478366126c6e75f2a1d7971574414f7aca45880089cd5f817e`). | **VERIFIED LOCALLY** |
| **S-4** | **Deploy Edge Function (`Session 2 — Approved Only`)** | Set Edge Function secret & deploy strictly against **`ildkkgjrolcjijwfokek`**:<br>`.\node_modules\.bin\supabase.cmd secrets set --project-ref ildkkgjrolcjijwfokek CLOUD_SYNC_INTERNAL_SECRET=<secret>`<br>`.\node_modules\.bin\supabase.cmd functions deploy cloud-staff-admin-sync --project-ref ildkkgjrolcjijwfokek` | **NOT EXECUTED** |
| **S-5** | **Provision & Start Sync Daemon on TrueNAS (`Session 3 — After S-4 & Session 1`)** | Transfer `scripts/truenas-to-supabase-sync-daemon.cjs` (`EADC32EA...`) to `/mnt/data_pool/lesoft/`, verify `sha256sum`, configure `docker-compose-truenas.yml` env vars (`TRUENAS_PG_PASSWORD`, `SUPABASE_ANON_KEY`, `CLOUD_AUTH_SYNC_FUNCTION_URL`, `CLOUD_SYNC_INTERNAL_SECRET`) via private `0600` `.env`, and start `truenas-cloud-sync-daemon` ONLY after deployment approval. | **NOT EXECUTED** |

### Required Verification After Session 2/3 Execution
- Edge Function invocation with valid `CLOUD_SYNC_INTERNAL_SECRET` returns `200` and populates/back-links `users.auth_id` cleanly; unauthenticated call without secret fails closed (`401`/`403`).
- `public.nas_cloud_push_checkpoints` advances with `last_error IS NULL`.
- Temporarily disconnecting Supabase continues to allow healthy TrueNAS Desktop operations without failure (`TrueNAS-first` contract).

---

## 2. `BLK-03` — Cloudflare Zero Trust Prerequisites (`storage.lenas.me`)

- **Current Status:** **`BLOCKED`** *(Prior live probe confirmed `https://db.lenas.me` returns `200` while `https://storage.lenas.me/health` returned Cloudflare Access `403` denial)*

### Pre-Deployment Operator Checklist

| # | Check / External Action | Verification / Specification | Status |
|---|---|---|---|
| **C-1** | **Verify Zero Trust Application & Audience (`AUD`)** | In Cloudflare Zero Trust -> **Access -> Applications**, confirm application covering **`storage.lenas.me`** exists with expected Application Audience tag:<br>`AUD = f7396a5756561321141f2a4ed04bff96581921e4034f9955eacce52ac0aa3e77` | **PENDING OPERATOR** |
| **C-2** | **Configure Service Auth Rule for `le_make_cf_client_id`** | Add/verify a **`Service Auth`** (Non-Identity) Access policy on **`storage.lenas.me`** accepting the service token matching **`le_make_cf_client_id`** (`CF-Access-Client-Id` / `CF-Access-Client-Secret`), aligned with the existing working policy on `db.lenas.me`. | **PENDING OPERATOR** |
| **C-3** | **Ensure Storage Is NEVER Publicly Exposed** | Verify **Bypass** is **NOT** selected! Unauthenticated browsers or curl requests missing `CF-Access-Client-Id` + `CF-Access-Client-Secret` must remain blocked at Cloudflare Access (`403` / login challenge). Even inside the tunnel, `nas-storage-server.js` enforces Bearer JWT auth (`role: nas_authenticated`). | **PENDING OPERATOR** |
| **C-4** | **Verify Strict Client Allowlists (`Already Complete in Code`)** | Desktop [cloudflareTunnel.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/utils/cloudflareTunnel.ts) and WordPress `LEMakeNasDbClient::get_approved_cf_headers()` send `CF-Access-Client-*` headers strictly to exact `https://db.lenas.me` and `https://storage.lenas.me` (`443`, zero userinfo `@`, zero lookalike hosts). | **VERIFIED LOCALLY** |

### Safe Post-Change Live Validation Probes (`Authorized Maintenance Only`)
1. **Negative / Public Exposure Guard (`Must Be Denied`):**
   Query `https://storage.lenas.me/health` **without** `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers -> **Must fail closed (`403` / Cloudflare Access challenge; never `200`).**
2. **Authorized Service Token Probe (`Must Reach Storage Health`):**
   Query `https://storage.lenas.me/health` **with** valid `CF-Access-Client-Id` + `CF-Access-Client-Secret` headers -> **Must return HTTP `200` `{"status":"healthy","protectedStorage":true,"encryption":"AES-256-GCM"}`** once `nas-storage-server.js` (`Session 3`) is running.
3. **Storage JWT Guard Probe (`Zero Public File Reads`):**
   Query `https://storage.lenas.me/files/probe.png` **with** Cloudflare Service Token headers but **without** `Authorization: Bearer <nas_authenticated_jwt>` -> Cloudflare passes to origin, and origin `nas-storage-server.js` **must reject with HTTP `401`/`403`**.
