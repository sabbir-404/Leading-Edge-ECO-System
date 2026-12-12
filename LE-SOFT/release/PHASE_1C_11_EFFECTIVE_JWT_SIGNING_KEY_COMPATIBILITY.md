# LE-SOFT Phase 1C.11 — Effective JWT Signing-Key Compatibility Analysis & Operator Verification Command

**Date:** November 19, 2026 (`+06:00`)  
**Final Verification Result:** **`UNAVAILABLE`** (`JWT_SIGNING_KEY_UNAVAILABLE` — Live TrueNAS inspection blocked pending interactive operator `sudo`; effective comparison methodology, Node/PostgREST parity & local synthetic end-to-end validation **PASS**)  
**Remediation Worktree:** `F:\Code\Leading-Edge-phase1c4-jwt\LE-SOFT` (`chore/phase1c4-jwt-fail-closed`, `0` commits ahead of `05af3c7355a2e24fe0365430035befecc004ffc3`)  
**Continues From:** [PHASE_1C_10_BASELINE_COMPARISON_AND_JWT_KEY_COMPATIBILITY.md](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/release/PHASE_1C_10_BASELINE_COMPARISON_AND_JWT_KEY_COMPATIBILITY.md)

---

## Executive Summary

Phase 1C.11 audited PostgREST 12.2.0 (`postgrest/postgrest:v12.2.0`) effective configuration resolution, external secret files (`@filename`), JSON JWK/JWKS handling, in-database overrides (`pg_db_role_setting` and `db-pre-config`), and Node.js `Buffer.from(..., 'base64').toString('utf8')` key derivation in [scripts/nas-storage-server.js](file:///F:/Code/Leading-Edge-integration/LE-SOFT/scripts/nas-storage-server.js), validating every rule empirically against live disposable `postgrest/postgrest:v12.2.0`, `postgres:16-alpine`, and host Node runtimes using purely synthetic dummy values.

Because Antigravity's terminal cannot answer interactive `sudo` prompts (`permission denied` on `/var/run/docker.sock`, `sudo: a password is required` verified in Phase 1C.10), live runtime signing-key compatibility remains **`UNAVAILABLE`** (`JWT_SIGNING_KEY_UNAVAILABLE`). Section 6 supplies the finalized single interactive command for the authorized operator to run privately over SSH.

---

## 1. Exact Effective-Configuration Precedence Analysis (PostgREST 12.2.0)

Verified against official PostgREST v12 documentation, `postgrest --help`, `postgrest --example`, and empirical container runs of `postgrest/postgrest:v12.2.0` (`sha256:2cf1efd2c9c2`):

### 1.1 Configuration Layer Precedence (Lowest to Highest)

1. **Compiled Defaults** (`postgrest --example`):
   - `db-config = true`
   - `jwt-secret-is-base64 = false`
   - `db-pre-config` unset
2. **External Config File** (`[FILENAME]` passed in container `.Config.Entrypoint` / `.Config.Cmd` when non-flag path is specified):
   - INI `key = value` settings (`jwt-secret`, `jwt-secret-is-base64`, `db-config`, `db-pre-config`, `db-uri`).
   - Note: Empirical `postgrest/postgrest:v12.2.0` image inspection confirmed default image `Entrypoint=null`, `Cmd=["/bin/postgrest"]`, `WorkingDir=""` (`/`), with **no `/bin/sh`** (`HAS_BIN_SH_EXIT=127`).
3. **Environment Variables** (`PGRST_*`, overriding Config File):
   - `PGRST_JWT_SECRET`, `PGRST_JWT_SECRET_IS_BASE64`, `PGRST_DB_CONFIG`, `PGRST_DB_PRE_CONFIG`, `PGRST_DB_URI`.
4. **In-Database Overrides** (active unless effective `db-config = false`; overrides both Config File & Env):
   - **Role/Database settings (`pg_db_role_setting`)** ordered strictly lowest-to-highest:
     1. Cluster global defaults (`setrole = 0`, `setdatabase = 0`)
     2. Role-all in target database (`ALTER ROLE ALL IN DATABASE <db> SET ...` -> `setdatabase != 0`, `setrole = 0`)
     3. Active user role global (`ALTER ROLE <user> SET pgrst.*` -> `setrole != 0`, `setdatabase = 0`)
     4. Active user role in target database (`ALTER ROLE <user> IN DATABASE <db> SET pgrst.*` -> `setrole != 0`, `setdatabase != 0`)
   - **Pre-config function (`db-pre-config`)**: Empirically verified (`CASE_D_PRECONFIG_NO_ALTROLE`): when set without conflicting `ALTER ROLE IN DATABASE` overrides, `set_config('pgrst.jwt_secret', ..., true)` overrides Env/Conf. Empirically also observed (`HTTP_PREC_KEY=401` / `HTTP_ROLEDB_KEY=200` on `12.2.0`): `ALTER ROLE ... IN DATABASE ... SET pgrst.jwt_secret` retained precedence over transaction-local `pre_config_test()`. To obey the production safety rule (**never execute unknown functions on live production**), the comparator fails closed with `JWT_SIGNING_KEY_UNAVAILABLE` whenever any active `db-pre-config` function is configured.

### 1.2 Key Material Decoding Precedence After Winning `jwt-secret` & `jwt-secret-is-base64`

Once winning effective `(jwt_secret, jwt_secret_is_base64)` is resolved:
1. If `jwt_secret` begins with `@` -> resolve external file inside container (see Section 2).
2. If `jwt-secret-is-base64 = true`:
   - Empirically verified (`B64_std_b64`, `B64_std_ws`, `B64_urlsafe_b64` on `v12.2.0`): strips whitespace, normalizes `-`/`_` URL-safe characters to `+`/`/`, pads `=`, and decodes Base64 to raw secret octets.
3. Else (`jwt-secret-is-base64 = false`):
   - If stripped text starts with `{` and parses as JWK / JWKS JSON (`"kty"` or `"keys"`):
     - Single `{"kty": "oct", "k": "..."}`: Base64URL-decodes `k` to raw secret octets.
     - JWKS `{"keys": [...]}`: inspects symmetric `kty == "oct"` entries compatible with `HS256` (`alg` unset or `"HS256"`). If zero symmetric `oct` `HS256` keys exist (e.g., RSA/EC asymmetric-only JWKS), returns `JWT_SIGNING_KEYS_MISMATCH` because NAS Storage only signs/verifies `HS256`. If multiple distinct symmetric keys exist in a rotation set, fails closed cleanly (`JWT_SIGNING_KEY_UNAVAILABLE`).
   - Otherwise (literal passphrase): UTF-8 encodes the exact winning string.

---

## 2. External-File Reference (`@filename`) Handling

Empirical testing against live `postgrest/postgrest:v12.2.0` established three critical behaviors:
1. **`@filename` works in both Config Files and Environment Variables** (`PGRST_JWT_SECRET=@sec_lf.txt`, resolved relative to container `WorkingDir`, or `/` when `WorkingDir` is empty, if not starting with `/`).
2. **Exact Newline Handling (`rstrip('\n')` once, NOT `.strip()`):**
   - `secret_lf_test_32_characters_len!!\n` -> `--dump-config` and HTTP auth used `"secret_lf_test_32_characters_len!!"` (`HTTP 200` stripped vs `HTTP 401` with `\n`).
   - `secret_crlf_test_32_characters_len!\r\n` -> `--dump-config` retained trailing `\r` (`"secret_crlf_test_32_characters_len!\r"`).
   - `secret_2lf_test_32_characters_len!\n\n` -> stripped only ONE `\n`, leaving one `\n`.
   - `  file_dummy_ws...  \r\n` -> preserved leading and trailing spaces (`"  file_dummy_ws...  \r"`).
   - Comparator rule implemented verbatim: strip **at most one trailing `\n` (`0x0A`)** after UTF-8 decode (`text[:-1] if text.endswith("\n") else text`).
3. **In-Memory Reading Without `/bin/sh` or Disk Temp Files:** Because `postgrest/postgrest:v12.2.0` has no `/bin/sh`, the comparator streams `docker cp <container>:<path> -` into Python `io.BytesIO` and reads the tar payload directly in RAM (`0` host temp files).

---

## 3. In-Database Override & November 18 Snapshot Assessment

### 3.1 Evidence From Phase 1C.5 Live Audit & November 18 Backup (`20261118_170145`)

- **PostgREST Container (`phase1c5_live_audit_20261118_170145.txt#L380-L387`):** `lesoft-db-api-lesoft-db-api-1` ran `postgrest/postgrest:v12.2.0`, `Mounts=[]`, `EnvKeys`: `PGRST_DB_ANON_ROLE`, `PGRST_JWT_SECRET`, `PGRST_DB_URI`, `PGRST_DB_SCHEMA`. Active PG session (`#L529`): user `admin`, `application_name = PostgREST 12.2.0`.
- **PostgreSQL Functions (`#L1209-L1228` & `lesoft_production_backup_20261118_170145.dump.toc`):** Only `17` `public` functions existed in the Nov 18 backup (`fn_sync_make_product_category*`, `generate_*`, `portal_authenticate_staff`, `update_*`, `uuid_*`); zero `pre_config` or `pgrst` schema functions existed.
- **Global Roles Backup (`lesoft_globals_20261118_170145.sql`):** Verified via boolean-only scan (zero SQL or credentials printed): `HAS_PGRST_IN_GLOBALS_SQL=False`, `HAS_ALTER_DATABASE=False`, `HAS_ALTER_ROLE_SET=False`.

### 3.2 Live Runtime Policy Implemented in Operator Script

Because live production could have changed since November 18, the operator script **does not assume** Nov 18 state:
- When `db-config` is not explicitly `false`, it inspects `lesoft-postgres` read-only via `docker exec lesoft-postgres psql -U <uri_user> -d <uri_db> -v ON_ERROR_STOP=1 -At -c ...` (no password in CLI args or env; relies safely on container local socket auth — if `psql` returns non-zero, fails closed immediately with `JWT_SIGNING_KEY_UNAVAILABLE`).
- Queries `pg_db_role_setting` via `json_agg(...) ORDER BY prio ASC` (lossless handling of special characters) for `pgrst.jwt_secret`, `pgrst.jwt_secret_is_base64`, and `pgrst.db_pre_config`.
- If any effective `db-pre-config` exists (`PGRST_DB_PRE_CONFIG`, config file, or `pg_db_role_setting`), refuses to execute it and emits `JWT_SIGNING_KEY_UNAVAILABLE`.

---

## 4. NAS Storage Server Decoding Behavior (`scripts/nas-storage-server.js`)

From [scripts/nas-storage-server.js#L43-L45, #L70](file:///F:/Code/Leading-Edge-integration/LE-SOFT/scripts/nas-storage-server.js#L43-L70):

```js
const jwtSecret = process.env.NAS_JWT_SECRET_B64
  ? Buffer.from(process.env.NAS_JWT_SECRET_B64, 'base64').toString('utf8')
  : String(process.env.NAS_JWT_SECRET || '');
...
const expected = crypto.createHmac('sha256', jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
```

Key exactness requirements replicated verbatim:
1. `NAS_JWT_SECRET_B64` takes precedence whenever non-empty (`Boolean`).
2. Python `base64.b64decode` cannot be substituted directly because Node `Buffer.from(s, 'base64')` ignores whitespace, normalizes `-`/`_`, tolerates missing `=` padding, stops at `=`, and ignores trailing non-Base64 text, after which `.toString('utf8')` replaces any invalid UTF-8 byte sequence with U+FFFD (`EF BF BD`) before `crypto.createHmac` converts the JS string to UTF-8 bytes.
3. Fallback when `NAS_JWT_SECRET_B64` is empty/unset: raw `NAS_JWT_SECRET` encoded as UTF-8 bytes.

---

## 5. Synthetic Comparison & Parity Test Results (Local Workstation)

All checks executed on the local workstation using strictly synthetic dummy secrets (all disposable test containers & networks removed immediately in `finally`):

| Verification Suite | Scope Covered | Observed Result |
| --- | --- | --- |
| **PostgREST v12.2.0 Empirical Binary Probes** (`--dump-config` + HTTP `200`/`401`) | `@filename` trailing `\n`, `\r\n`, `\n\n`, leading/trailing spaces; `PGRST_JWT_SECRET_IS_BASE64=true` with spaced & URL-safe Base64; JWKS `oct`; `ALTER ROLE ALL` < `ALTER DATABASE` < `ALTER ROLE` < `ALTER ROLE IN DATABASE`; `PGRST_DB_CONFIG=false`; image `/bin/sh` absence (`exit 127`) | **PASS** (100% empirically confirmed) |
| **Node `Buffer.from(..., 'base64').toString('utf8')` Parity** | `6/6` tricky vectors (standard padded, unpadded, whitespace/newlines, URL-safe + invalid UTF-8, `0x80–0xFF` high bytes, trailing chars after `=`) compared byte-for-byte vs real local `node` process | **`NODE_BASE64_PARITY_6_OF_6_PASS`** |
| **Full 10-Case E2E Docker Container Matrix** | Plain UTF-8 `MATCH`, `MISMATCH`, config file shadowed by Env `MATCH`, `@sec_lf.txt` `MATCH`, `@sec_crlf.txt` `MISMATCH`/`MATCH`, non-UTF-8 `IS_BASE64=true` vs Node U+FFFD `MISMATCH`, JWKS `oct` `MATCH`, `ALTER ROLE IN DATABASE` override `MISMATCH`/`MATCH`, `PGRST_DB_CONFIG=false` `MATCH`, `PGRST_DB_PRE_CONFIG` + missing container `UNAVAILABLE` | **`ALL_10_E2E_SYNTHETIC_COMPAT_TESTS_PASS`** |
| **Final `json_agg` Upgrade Verification** | Syntax (`py_compile` exit `0`) + live container test with special characters (`\|` and spaces) stored inside PostgreSQL `pg_db_role_setting` | **`FINAL_JSON_AGG_SCRIPT_VERIFICATION_PASS`** |

---

## 6. Complete Interactive TrueNAS Operator Command

Antigravity cannot supply an interactive `sudo` password (`permission denied` on `/var/run/docker.sock`, `sudo: a password is required`). Connect interactively using the dedicated key, then run the single self-contained command below (`sudo -v` caches credentials cleanly on `/dev/tty` before the stdin heredoc; zero secrets are written to disk, CLI args, history, or output):

```powershell
ssh -tt -i "$env:USERPROFILE\.ssh\id_ed25519_truenas" -o IdentitiesOnly=yes truenas_admin@100.88.85.6
```

Once connected, paste privately:

```bash
sudo -v && sudo python3 - <<'PY'
import base64, hmac, io, json, posixpath, re, subprocess, sys, tarfile, urllib.parse

def inspect_c(name):
    p = subprocess.run(["docker", "inspect", name], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    if p.returncode != 0:
        return None
    arr = json.loads(p.stdout.decode("utf-8"))
    return arr[0] if arr else None

def read_cfile(container, path, workdir):
    abs_p = path if path.startswith("/") else posixpath.join(workdir or "/", path)
    abs_p = posixpath.normpath(abs_p)
    p = subprocess.run(["docker", "cp", f"{container}:{abs_p}", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    if p.returncode != 0 or not p.stdout:
        return None
    with tarfile.open(fileobj=io.BytesIO(p.stdout), mode="r|*") as tf:
        for m in tf:
            if m.isfile():
                f = tf.extractfile(m)
                return f.read() if f else b""
    return None

def parse_conf(raw):
    out = {}
    for line in raw.decode("utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        k, v = k.strip().lower(), v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
            v = v[1:-1]
        out[k] = v
    return out

def parse_pg_uri(uri):
    s = (uri or "").strip()
    if s.startswith("postgres://") or s.startswith("postgresql://"):
        u = urllib.parse.urlparse(s)
        user = urllib.parse.unquote(u.username) if u.username else None
        db = urllib.parse.unquote(u.path.lstrip("/")) if u.path and u.path != "/" else user
        return user, db
    kv = {m.group(1).lower(): (m.group(3) if m.group(3) is not None else m.group(2))
          for m in re.finditer(r"(\w+)\s*=\s*('([^']*)'|\S+)", s)}
    return kv.get("user"), kv.get("dbname") or kv.get("user")

def resolve_at(val, container, workdir):
    if isinstance(val, str) and val.startswith("@"):
        raw = read_cfile(container, val[1:], workdir)
        if raw is None:
            return None
        try:
            t = raw.decode("utf-8")
        except UnicodeDecodeError:
            return None
        return t[:-1] if t.endswith("\n") else t
    return val

def pgrst_b64_decode(s):
    n = re.sub(r"\s+", "", s).replace("-", "+").replace("_", "/")
    n += "=" * ((4 - len(n) % 4) % 4)
    return base64.b64decode(n, validate=True)

def node_b64_utf8_bytes(val):
    allowed = set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/")
    cleaned = []
    for ch in val:
        if ch in allowed:
            cleaned.append(ch)
        elif ch == "-":
            cleaned.append("+")
        elif ch == "_":
            cleaned.append("/")
        elif ch == "=":
            break
    j = "".join(cleaned)
    j = j[:len(j) - (1 if len(j) % 4 == 1 else 0)]
    j += "=" * ((4 - len(j) % 4) % 4)
    return base64.b64decode(j).decode("utf-8", errors="replace").encode("utf-8")

def main():
    db_c, st_c, pg_c = "lesoft-db-api-lesoft-db-api-1", "lesoft-storage-lesoft-storage-1", "lesoft-postgres"
    di, si = inspect_c(db_c), inspect_c(st_c)
    if not di or not si or not di.get("State", {}).get("Running") or not si.get("State", {}).get("Running"):
        print("JWT_SIGNING_KEY_UNAVAILABLE"); return

    dc = di.get("Config", {})
    dw = dc.get("WorkingDir") or "/"
    de = {k: v for k, _, v in (x.partition("=") for x in (dc.get("Env") or []))}

    tokens = list(dc.get("Entrypoint") or []) + list(dc.get("Cmd") or [])
    for tok in tokens:
        if posixpath.basename(tok) in ("sh", "bash", "ash", "dash"):
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return

    fcfg = {}
    for tok in tokens:
        if tok and not tok.startswith("-") and posixpath.basename(tok) != "postgrest":
            raw_c = read_cfile(db_c, tok, dw)
            if raw_c is None:
                print("JWT_SIGNING_KEY_UNAVAILABLE"); return
            fcfg.update(parse_conf(raw_c))

    uri = de.get("PGRST_DB_URI", fcfg.get("db-uri", ""))
    db_cfg = de.get("PGRST_DB_CONFIG", fcfg.get("db-config", "true"))
    pre_cfg = de.get("PGRST_DB_PRE_CONFIG", fcfg.get("db-pre-config", ""))
    sec = de.get("PGRST_JWT_SECRET", fcfg.get("jwt-secret", ""))
    is_b64 = de.get("PGRST_JWT_SECRET_IS_BASE64", fcfg.get("jwt-secret-is-base64", "false"))

    if str(db_cfg).strip().lower() not in ("false", "0", "no"):
        pi = inspect_c(pg_c)
        if not pi or not pi.get("State", {}).get("Running"):
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
        u, db = parse_pg_uri(uri)
        if not u or not db:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
        sql = """
SELECT COALESCE(json_agg(json_build_object('k', setting_name, 'v', setting_val) ORDER BY prio ASC), '[]'::json)
FROM (
  SELECT
    split_part(kv, '=', 1) AS setting_name,
    substring(kv FROM position('=' IN kv) + 1) AS setting_val,
    CASE WHEN s.setdatabase <> 0 AND s.setrole <> 0 THEN 4
         WHEN s.setrole <> 0 THEN 3
         WHEN s.setdatabase <> 0 THEN 2
         ELSE 1 END AS prio
  FROM pg_db_role_setting s, unnest(s.setconfig) AS kv
  WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
    AND s.setrole IN (0, (SELECT oid FROM pg_roles WHERE rolname = current_user))
    AND kv LIKE 'pgrst.%'
) q;
"""
        pr = subprocess.run(["docker", "exec", pg_c, "psql", "-U", u, "-d", db, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        if pr.returncode != 0:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
        try:
            rows = json.loads(pr.stdout.decode("utf-8").strip() or "[]")
        except Exception:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
        for item in rows:
            k, v = str(item.get("k", "")).strip().lower(), str(item.get("v", ""))
            if k == "pgrst.jwt_secret":
                sec = v
            elif k == "pgrst.jwt_secret_is_base64":
                is_b64 = v
            elif k == "pgrst.db_pre_config":
                pre_cfg = v
        if str(pre_cfg or "").strip():
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return

    if not sec:
        print("JWT_SIGNING_KEY_UNAVAILABLE"); return
    rsec = resolve_at(sec, db_c, dw)
    if rsec is None:
        print("JWT_SIGNING_KEY_UNAVAILABLE"); return

    if str(is_b64).strip().lower() in ("true", "1", "yes", "on"):
        try:
            p_bytes = pgrst_b64_decode(rsec)
        except Exception:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
    else:
        st = rsec.lstrip()
        if st.startswith("{"):
            try:
                jo = json.loads(st)
            except Exception:
                jo = None
            if isinstance(jo, dict) and ("kty" in jo or "keys" in jo):
                keys = jo.get("keys") if isinstance(jo.get("keys"), list) else [jo]
                octs = []
                for ko in keys:
                    if isinstance(ko, dict) and ko.get("kty") == "oct" and isinstance(ko.get("k"), str):
                        alg = ko.get("alg")
                        if alg and alg != "HS256":
                            continue
                        try:
                            rk = ko["k"]
                            octs.append(base64.urlsafe_b64decode(rk + "=" * ((4 - len(rk) % 4) % 4)))
                        except Exception:
                            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
                if not octs:
                    print("JWT_SIGNING_KEYS_MISMATCH"); return
                if len(set(octs)) > 1:
                    print("JWT_SIGNING_KEY_UNAVAILABLE"); return
                p_bytes = octs[0]
            else:
                p_bytes = rsec.encode("utf-8")
        else:
            p_bytes = rsec.encode("utf-8")

    se = {k: v for k, _, v in (x.partition("=") for x in (si.get("Config", {}).get("Env") or []))}
    b64 = se.get("NAS_JWT_SECRET_B64", "")
    if b64:
        try:
            s_bytes = node_b64_utf8_bytes(b64)
        except Exception:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
    else:
        rn = se.get("NAS_JWT_SECRET", "")
        if not rn:
            print("JWT_SIGNING_KEY_UNAVAILABLE"); return
        s_bytes = rn.encode("utf-8")

    if not p_bytes or not s_bytes:
        print("JWT_SIGNING_KEY_UNAVAILABLE"); return
    print("JWT_SIGNING_KEYS_MATCH" if hmac.compare_digest(p_bytes, s_bytes) else "JWT_SIGNING_KEYS_MISMATCH")

try:
    main()
except Exception:
    print("JWT_SIGNING_KEY_UNAVAILABLE")
PY
```

---

## 7. Production Safety Confirmation (**PASS**)

Confirmed zero writes, restarts, or modifications across all protected boundaries:
- TrueNAS Docker containers (`lesoft-db-api-lesoft-db-api-1`, `lesoft-storage-lesoft-storage-1`, `lesoft-postgres`), Docker Compose, PostgreSQL roles/grants, and Migration `007` remain unmodified (`0` live writes, `0` restarts).
- `F:\Code\Leading-Edge-integration\LE-SOFT`, `F:\Code\Leading Edge\LE-SOFT`, `F:\Repository\Dev-Leading-Edge`, SQL migrations `001`–`007`, Hostinger WordPress, Supabase Cloud, Cloudflare Access, and `Tallydata`/`Tallydata01` remain unmodified.
- Installed desktop profiles (`%APPDATA%\LESOFT\supabase-config.json` & `%APPDATA%\LE-SOFT\supabase-config.json`) remain untouched (`950 B`, SHA-256 `BED30E912D7CF7CFE80CFD1779D3ED50CA7BC4721E1AAF43399D1F9F540F3DEF`).
- Remediation worktree remains at `0` commits ahead of `05af3c7355a2e24fe0365430035befecc004ffc3`; zero JWTs were generated or issued.

---

## 8. Remaining Limitations

| Item | Status | Impact / Next Action |
| --- | --- | --- |
| Live TrueNAS signing-key comparison | **`UNAVAILABLE` (`NOT VERIFIED`)** | Requires interactive operator `sudo` execution of the Section 6 command on `100.88.85.6`. Do not issue a workstation JWT unless output is `JWT_SIGNING_KEYS_MATCH`. |
| Production `db-pre-config` functions | **Never executed on production** | If PostgREST uses an active `db-pre-config` function dynamically computing `pgrst.jwt_secret`, the script fails closed (`JWT_SIGNING_KEY_UNAVAILABLE`) for safety; operator inspection of `pg_proc` on an isolated clone would be required first. |
| `psql` container local socket auth | **Assumed from Nov 18 audit** | If `lesoft-postgres` `pg_hba.conf` blocks passwordless Unix socket `psql`, `docker exec ... psql` fails cleanly (`JWT_SIGNING_KEY_UNAVAILABLE`) without exposing passwords. |
