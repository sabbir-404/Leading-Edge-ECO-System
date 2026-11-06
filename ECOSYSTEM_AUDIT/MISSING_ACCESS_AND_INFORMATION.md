# LE-SOFT Ecosystem — Missing Access, Credentials & External Blockers

**Document Path:** `ECOSYSTEM_AUDIT/MISSING_ACCESS_AND_INFORMATION.md`  
**Date:** November 4, 2026  
**Purpose:** Comprehensive Record of Inaccessible Systems, Blocked Environments, and Operational Dependencies Required to Lift the Release Gate.

---

## 1. Summary of Accessible vs. Inaccessible Systems

| Target System / Interface | Verification Method | Status | Notes |
|---|---|:---:|---|
| **TrueNAS PostgREST (100.88.85.6:3001)** | TCP Probe & HTTP REST | 🟢 Accessible | Online over Tailscale; confirmed VULN-01 leak. |
| **TrueNAS MinIO Storage (100.88.85.6:8081)** | TCP Probe & HTTP GET | 🟢 Accessible | Online; requires authentication (401). |
| **Public Store (leadingedge.com.bd)** | HTTPS GET | 🟢 Accessible | Online; responds with HTTP 200 via Cloudflare. |
| **Staff Portal (portal.leadingedge.com.bd)** | HTTPS GET | 🟢 Accessible | Online; responds with HTTP 200 via Cloudflare. |
| **Cloudflare Tunnels (db.lenas.me, storage.lenas.me)** | HTTPS GET | 🟡 Protected | Responds with HTTP 403 Forbidden (mTLS / Cloudflare Access token required). |
| **Supabase Cloud REST (ildkkgjrolcjijwfokek)** | HTTPS REST | 🟢 Accessible | Service online; `make_*` tables return 401/42501 as designed. |
| **Supabase Cloud MCP Server** | Tool Invocation | 🔴 Misconfigured | Bound to `qqbmenzwhbdzliuzdbqk` (medical database), NOT `ildkkgjrolcjijwfokek`. |
| **TrueNAS Host SSH / Direct PostgreSQL 5432** | Direct TCP / SSH | 🔴 Inaccessible | Direct psql / SSH credentials are not provided in workspace environment. |
| **Hostinger SSH / Direct Portal public_html** | Direct SSH | 🔴 Inaccessible | SSH credentials for `portal.leadingedge.com.bd` exist only as GitHub Secrets. |
| **Supabase Auth Profile Linking** | Database Query | 🟡 Incomplete | Two staff profiles in `public.users` have `NULL` in `auth_id`. |

---

## 2. Detailed Breakdown of Missing Access & Blockers

### 2.1 Supabase MCP Tool Misconfiguration
- **Observed Behavior:**
  When calling `get_project_url` via the IDE's lazy MCP tools, the server reported:
  `{"url":"https://qqbmenzwhbdzliuzdbqk.supabase.co"}`.
  Listing tables returned `medical_reports`, `vaccine_records`, `test_results`, and `share_links`.
- **Blocker:**
  The IDE's Supabase MCP server is pointed to an entirely different, unrelated application. Queries through MCP cannot inspect or verify tables in Leading Edge project `ildkkgjrolcjijwfokek`.
- **Requirement to Unblock:**
  Update the MCP configuration (`mcp_servers.json` or `.gemini/config/`) to point to project reference `ildkkgjrolcjijwfokek` with appropriate read-only tokens.

---

### 2.2 Direct TrueNAS PostgreSQL (Port 5432) Administrative Access
- **Observed Behavior:**
  While PostgREST port 3001 is reachable over Tailscale, direct database connections (`psql -h 100.88.85.6 -p 5432 -U postgres -d lesoft`) require administrator database credentials that are intentionally omitted from local repository source files and `.env.local` to prevent secret leakage.
- **Blocker:**
  Executing DDL scripts (`scripts/truenas-security-hardening.sql`) to close the VULN-01 leak cannot be done via PostgREST; it requires direct PostgreSQL connection on port 5432.
- **Requirement to Unblock:**
  A designated systems administrator must log into the TrueNAS web interface (`http://100.88.85.6`) or access Portainer container `lesoft-postgrest` / host PostgreSQL directly to execute the hardening script.

---

### 2.3 Cloudflare Access Service Tokens for `db.lenas.me`
- **Observed Behavior:**
  Direct curl / web requests to `https://db.lenas.me` return HTTP 403 Forbidden with Cloudflare Access challenge screens.
- **Blocker:**
  Local scripts cannot verify the public tunnel route from external networks without Cloudflare Access Service Token headers (`CF-Access-Client-Id` and `CF-Access-Client-Secret`).
- **Requirement to Unblock:**
  Configure valid test service credentials in `.env.local` if external WAN tunnel verification is required.

---

### 2.4 Hostinger Portal Production SSH
- **Observed Behavior:**
  Direct terminal access to `/home/<account>/domains/portal.leadingedge.com.bd/public_html` is not available from this development workstation.
- **Blocker:**
  Inspecting active PHP files, WordPress options (`le_make_supabase_service_key`), and server-side logs on Hostinger cannot be done interactively.
- **Requirement to Unblock:**
  Administrative verification via Hostinger hPanel or triggering the verified GitHub Actions deployment workflow with preflight checks (`GITHUB-HOSTINGER-SETUP.md`).

---

### 2.5 Unlinked Staff Accounts in Supabase Auth
- **Observed Behavior:**
  Two active staff records in `public.users` on Supabase have `auth_id IS NULL`.
- **Blocker:**
  These staff members cannot sign in through Supabase Auth or access the mobile/web sales portal.
- **Requirement to Unblock:**
  The corporate administrator must execute an administrative account link or invite reset flow in the Supabase Dashboard, assigning a valid Auth UUID to each active employee record.

---

## 3. Operational Prerequisites Before Proceeding to Execution

To transition from the **Discovery & Audit Phase** to the **Controlled Execution Phase**, the following administrative actions are required from system administrators:

1. **Re-bind Supabase MCP:** Change project reference to `ildkkgjrolcjijwfokek`.
2. **Apply TrueNAS Security Patch:** Run `truenas-security-hardening.sql` with `billing_customers` and `make_costing_requests` added to the revocation list.
3. **Deploy Edge Function:** Deploy `make-data-gateway` to Supabase Cloud using Supabase CLI.
4. **Synchronize Repositories:** Pull `Dev-Leading-Edge` portal plugin `v1.8.21` into the main ecosystem.
5. **Execute Dry-Run Recovery:** Run Section 2 of `proposed_production_recovery.sql` on Supabase Cloud to verify the proposed reconciliation manifest.

