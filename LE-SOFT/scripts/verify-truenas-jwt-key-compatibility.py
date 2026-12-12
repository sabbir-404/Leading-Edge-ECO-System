#!/usr/bin/env python3
"""
LE-SOFT Phase 1C.11 - Read-Only Effective JWT Signing-Key Compatibility Checker.

Compares the exact effective HMAC-SHA256 signing-key bytes consumed by:
  1. PostgREST 12.2.0 (container: lesoft-db-api-lesoft-db-api-1)
  2. NAS Storage Server (container: lesoft-storage-lesoft-storage-1)

Security guarantees:
  - Read-only across containers and PostgreSQL catalogs.
  - Never executes db-pre-config functions on production (fails closed with UNAVAILABLE).
  - Keeps all configuration and secret material strictly in process memory.
  - Never prints secrets, Base64 payloads, key bytes, hashes, lengths, JWTs, or tracebacks.
  - Prints strictly one keyword to stdout:
      JWT_SIGNING_KEYS_MATCH
      JWT_SIGNING_KEYS_MISMATCH
      JWT_SIGNING_KEY_UNAVAILABLE
"""

from __future__ import annotations

import argparse
import base64
import hmac
import io
import json
import posixpath
import re
import subprocess
import sys
import tarfile
import urllib.parse
from typing import Any, Dict, List, Optional, Tuple


OUT_MATCH = "JWT_SIGNING_KEYS_MATCH"
OUT_MISMATCH = "JWT_SIGNING_KEYS_MISMATCH"
OUT_UNAVAILABLE = "JWT_SIGNING_KEY_UNAVAILABLE"

_SHELL_BASENAMES = {"sh", "bash", "ash", "dash", "zsh", "ksh"}
_B64_STANDARD_CHARS = set(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
)


def inspect_container(name: str) -> Optional[Dict[str, Any]]:
    """Inspect a container via Docker without emitting inspect output or errors."""
    proc = subprocess.run(
        ["docker", "inspect", name],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
    )
    if proc.returncode != 0 or not proc.stdout:
        return None
    try:
        parsed = json.loads(proc.stdout.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(parsed, list) or not parsed:
        return None
    return parsed[0] if isinstance(parsed[0], dict) else None


def read_container_file(
    container: str, file_path: str, workdir: str
) -> Optional[bytes]:
    """Stream a container file into memory via `docker cp ... -` tar stream."""
    if not file_path:
        return None
    abs_path = (
        file_path
        if file_path.startswith("/")
        else posixpath.join(workdir or "/", file_path)
    )
    abs_path = posixpath.normpath(abs_path)
    proc = subprocess.run(
        ["docker", "cp", f"{container}:{abs_path}", "-"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
    )
    if proc.returncode != 0 or not proc.stdout:
        return None
    try:
        with tarfile.open(fileobj=io.BytesIO(proc.stdout), mode="r|*") as tf:
            for member in tf:
                if member.isfile():
                    fh = tf.extractfile(member)
                    return fh.read() if fh is not None else b""
    except Exception:
        return None
    return None


def _strip_unquoted_comment(raw_val: str) -> str:
    """Strip inline `# comment` only when outside single/double quotes."""
    val = raw_val.strip()
    if not val:
        return ""
    if val[0] in ('"', "'"):
        quote = val[0]
        escaped = False
        for idx in range(1, len(val)):
            ch = val[idx]
            if escaped:
                escaped = False
                continue
            if ch == "\\" and quote == '"':
                escaped = True
                continue
            if ch == quote:
                return val[: idx + 1].strip()
        return val
    hash_idx = val.find(" #")
    if hash_idx != -1:
        return val[:hash_idx].strip()
    if val.startswith("#"):
        return ""
    return val


def parse_postgrest_conf(raw_bytes: bytes) -> Dict[str, str]:
    """Parse key = value directives from a PostgREST configuration file."""
    parsed: Dict[str, str] = {}
    for line in raw_bytes.decode("utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, raw_val = stripped.split("=", 1)
        key = key.strip().lower()
        val = _strip_unquoted_comment(raw_val)
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            inner = val[1:-1]
            if val[0] == '"':
                inner = (
                    inner.replace('\\"', '"')
                    .replace("\\\\", "\\")
                    .replace("\\n", "\n")
                    .replace("\\r", "\r")
                    .replace("\\t", "\t")
                )
            val = inner
        parsed[key] = val
    return parsed


def parse_pg_uri(uri: str) -> Tuple[Optional[str], Optional[str]]:
    """Extract PostgreSQL username and database name from URI or libpq conninfo."""
    text = (uri or "").strip()
    if not text:
        return None, None
    if text.startswith("postgres://") or text.startswith("postgresql://"):
        parsed = urllib.parse.urlparse(text)
        user = urllib.parse.unquote(parsed.username) if parsed.username else None
        path = parsed.path.lstrip("/") if parsed.path else ""
        dbname = urllib.parse.unquote(path) if path else user
        return user, dbname
    kv: Dict[str, str] = {}
    for match in re.finditer(r"(\w+)\s*=\s*('([^']*)'|\S+)", text):
        val = match.group(3) if match.group(3) is not None else match.group(2)
        kv[match.group(1).lower()] = val
    user = kv.get("user")
    dbname = kv.get("dbname") or user
    return user, dbname


def resolve_at_file_secret(
    value: str, container: str, workdir: str
) -> Optional[str]:
    """
    Resolve PostgREST `@filename` external secret references cleanly.

    Empirical PostgREST v12.2.0 behavior strips strictly at most ONE trailing LF (`\n`),
    preserving CR (`\r`), additional newlines, and leading/trailing spaces.
    """
    if not isinstance(value, str):
        return None
    if not value.startswith("@"):
        return value
    raw_bytes = read_container_file(container, value[1:], workdir)
    if raw_bytes is None:
        return None
    try:
        decoded = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return decoded[:-1] if decoded.endswith("\n") else decoded


def decode_postgrest_base64(text: str) -> Optional[bytes]:
    """Decode Base64 following PostgREST v12.2.0 (`jwt-secret-is-base64 = true`)."""
    try:
        norm = re.sub(r"\s+", "", text).replace("-", "+").replace("_", "/")
        norm += "=" * ((4 - len(norm) % 4) % 4)
        return base64.b64decode(norm, validate=True)
    except Exception:
        return None


def decode_node_b64_to_utf8_bytes(value: str) -> Optional[bytes]:
    """
    Replicate `Buffer.from(value, 'base64').toString('utf8')` in Node.js and re-encode
    as UTF-8 bytes matching `crypto.createHmac('sha256', jwtSecret)`.
    """
    try:
        cleaned: List[str] = []
        for ch in value:
            if ch in _B64_STANDARD_CHARS:
                cleaned.append(ch)
            elif ch == "-":
                cleaned.append("+")
            elif ch == "_":
                cleaned.append("/")
            elif ch == "=":
                break
        joined = "".join(cleaned)
        usable = len(joined) - (1 if len(joined) % 4 == 1 else 0)
        joined = joined[:usable]
        joined += "=" * ((4 - len(joined) % 4) % 4)
        raw = base64.b64decode(joined)
        return raw.decode("utf-8", errors="replace").encode("utf-8")
    except Exception:
        return None


def _is_truthy(val: Any) -> bool:
    return str(val).strip().lower() in ("true", "1", "yes", "on")


def _is_falsy(val: Any) -> bool:
    return str(val).strip().lower() in ("false", "0", "no", "off")


def resolve_postgrest_key_bytes(
    db_container: str, pg_container: str
) -> Tuple[str, Optional[bytes]]:
    """
    Resolve effective PostgREST v12.2.0 JWT verification key bytes.
    Returns `(status_or_ok, key_bytes)` where `status_or_ok` is `"OK"`,
    `OUT_MISMATCH`, or `OUT_UNAVAILABLE`.
    """
    db_info = inspect_container(db_container)
    if not db_info or not db_info.get("State", {}).get("Running"):
        return OUT_UNAVAILABLE, None

    cfg_obj = db_info.get("Config", {})
    workdir = cfg_obj.get("WorkingDir") or "/"
    env_map = {
        k: v
        for k, _, v in (x.partition("=") for x in (cfg_obj.get("Env") or []))
    }

    tokens = list(cfg_obj.get("Entrypoint") or []) + list(cfg_obj.get("Cmd") or [])
    for tok in tokens:
        if posixpath.basename(tok) in _SHELL_BASENAMES:
            # Shell wrappers can alter args/env before exec'ing postgrest; fail closed.
            return OUT_UNAVAILABLE, None

    file_cfg: Dict[str, str] = {}
    for tok in tokens:
        if not tok or posixpath.basename(tok) == "postgrest":
            continue
        if tok.startswith("-"):
            if tok in ("-v", "--version", "-h", "--help", "-e", "--example"):
                continue
            if tok in ("--dump-config", "--dump-schema"):
                continue
            return OUT_UNAVAILABLE, None
        raw_conf = read_container_file(db_container, tok, workdir)
        if raw_conf is None:
            return OUT_UNAVAILABLE, None
        file_cfg.update(parse_postgrest_conf(raw_conf))

    eff_uri = env_map.get("PGRST_DB_URI", file_cfg.get("db-uri", ""))
    eff_db_cfg = env_map.get("PGRST_DB_CONFIG", file_cfg.get("db-config", "true"))
    eff_pre_cfg = env_map.get(
        "PGRST_DB_PRE_CONFIG", file_cfg.get("db-pre-config", "")
    )
    eff_secret = env_map.get("PGRST_JWT_SECRET", file_cfg.get("jwt-secret", ""))
    eff_is_b64 = env_map.get(
        "PGRST_JWT_SECRET_IS_BASE64",
        file_cfg.get("jwt-secret-is-base64", "false"),
    )

    if not _is_falsy(eff_db_cfg):
        pg_info = inspect_container(pg_container)
        if not pg_info or not pg_info.get("State", {}).get("Running"):
            return OUT_UNAVAILABLE, None
        pg_user, pg_db = parse_pg_uri(eff_uri)
        if not pg_user or not pg_db:
            return OUT_UNAVAILABLE, None

        sql = """
SELECT COALESCE(
  json_agg(json_build_object('k', setting_name, 'v', setting_val) ORDER BY prio ASC),
  '[]'::json
)
FROM (
  SELECT
    split_part(kv, '=', 1) AS setting_name,
    substring(kv FROM position('=' IN kv) + 1) AS setting_val,
    CASE
      WHEN s.setdatabase <> 0 AND s.setrole <> 0 THEN 4
      WHEN s.setrole <> 0 THEN 3
      WHEN s.setdatabase <> 0 THEN 2
      ELSE 1
    END AS prio
  FROM pg_db_role_setting s, unnest(s.setconfig) AS kv
  WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
    AND s.setrole IN (0, (SELECT oid FROM pg_roles WHERE rolname = current_user))
    AND kv LIKE 'pgrst.%'
) q;
"""
        proc = subprocess.run(
            [
                "docker",
                "exec",
                pg_container,
                "psql",
                "-U",
                pg_user,
                "-d",
                pg_db,
                "-v",
                "ON_ERROR_STOP=1",
                "-At",
                "-c",
                sql,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
        )
        if proc.returncode != 0:
            return OUT_UNAVAILABLE, None
        try:
            rows = json.loads(proc.stdout.decode("utf-8").strip() or "[]")
        except Exception:
            return OUT_UNAVAILABLE, None
        for row in rows:
            if not isinstance(row, dict):
                return OUT_UNAVAILABLE, None
            k = str(row.get("k", "")).strip().lower()
            v = str(row.get("v", ""))
            if k == "pgrst.jwt_secret":
                eff_secret = v
            elif k == "pgrst.jwt_secret_is_base64":
                eff_is_b64 = v
            elif k == "pgrst.db_pre_config":
                eff_pre_cfg = v

        # Fail closed cleanly rather than executing unknown db-pre-config functions on production.
        if str(eff_pre_cfg or "").strip():
            return OUT_UNAVAILABLE, None

    if not eff_secret:
        return OUT_UNAVAILABLE, None

    resolved_secret = resolve_at_file_secret(eff_secret, db_container, workdir)
    if not resolved_secret:
        return OUT_UNAVAILABLE, None

    if _is_truthy(eff_is_b64):
        decoded = decode_postgrest_base64(resolved_secret)
        if not decoded:
            return OUT_UNAVAILABLE, None
        return "OK", decoded

    stripped = resolved_secret.lstrip()
    if stripped.startswith("{"):
        parsed_json: Any = None
        try:
            parsed_json = json.loads(stripped)
        except Exception:
            parsed_json = None
        if isinstance(parsed_json, dict) and (
            "kty" in parsed_json or "keys" in parsed_json
        ):
            keys = (
                parsed_json["keys"]
                if isinstance(parsed_json.get("keys"), list)
                else [parsed_json]
            )
            oct_keys: List[bytes] = []
            for key_obj in keys:
                if not isinstance(key_obj, dict):
                    continue
                if key_obj.get("kty") == "oct" and isinstance(
                    key_obj.get("k"), str
                ):
                    alg = key_obj.get("alg")
                    if alg and alg != "HS256":
                        continue
                    try:
                        raw_k = key_obj["k"]
                        padded = raw_k + "=" * ((4 - len(raw_k) % 4) % 4)
                        oct_keys.append(base64.urlsafe_b64decode(padded))
                    except Exception:
                        return OUT_UNAVAILABLE, None
            if not oct_keys:
                return OUT_MISMATCH, None
            if len(set(oct_keys)) > 1:
                return OUT_UNAVAILABLE, None
            return "OK", oct_keys[0]

    return "OK", resolved_secret.encode("utf-8")


def resolve_nas_storage_key_bytes(st_container: str) -> Tuple[str, Optional[bytes]]:
    """
    Resolve effective HMAC-SHA256 signing-key bytes for `lesoft-storage`
    matching `scripts/nas-storage-server.js` verbatim.
    """
    st_info = inspect_container(st_container)
    if not st_info or not st_info.get("State", {}).get("Running"):
        return OUT_UNAVAILABLE, None

    cfg_obj = st_info.get("Config", {})
    workdir = cfg_obj.get("WorkingDir") or "/usr/src/app"
    env_map = {
        k: v
        for k, _, v in (x.partition("=") for x in (cfg_obj.get("Env") or []))
    }

    # Safety check: if a JS entrypoint explicitly loads dotenv, fail closed because
    # container runtime env could be overridden inside Node after startup.
    tokens = list(cfg_obj.get("Entrypoint") or []) + list(cfg_obj.get("Cmd") or [])
    for tok in tokens:
        if isinstance(tok, str) and tok.endswith(".js"):
            js_bytes = read_container_file(st_container, tok, workdir)
            if js_bytes is not None:
                js_text = js_bytes.decode("utf-8", errors="replace")
                if re.search(r"require\(['\"]dotenv['\"]\)|from\s+['\"]dotenv['\"]", js_text):
                    return OUT_UNAVAILABLE, None

    b64_val = env_map.get("NAS_JWT_SECRET_B64", "")
    if b64_val:
        decoded = decode_node_b64_to_utf8_bytes(b64_val)
        if not decoded:
            return OUT_UNAVAILABLE, None
        return "OK", decoded

    raw_val = env_map.get("NAS_JWT_SECRET", "")
    if not raw_val:
        return OUT_UNAVAILABLE, None
    return "OK", raw_val.encode("utf-8")


def evaluate_compatibility(
    db_container: str = "lesoft-db-api-lesoft-db-api-1",
    st_container: str = "lesoft-storage-lesoft-storage-1",
    pg_container: str = "lesoft-postgres",
) -> str:
    """Compare effective key bytes using constant-time digest equality."""
    p_status, p_bytes = resolve_postgrest_key_bytes(db_container, pg_container)
    if p_status == OUT_MISMATCH:
        return OUT_MISMATCH
    if p_status != "OK" or not p_bytes:
        return OUT_UNAVAILABLE

    s_status, s_bytes = resolve_nas_storage_key_bytes(st_container)
    if s_status != "OK" or not s_bytes:
        return OUT_UNAVAILABLE

    return (
        OUT_MATCH if hmac.compare_digest(p_bytes, s_bytes) else OUT_MISMATCH
    )


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Read-only TrueNAS PostgREST vs NAS Storage effective JWT key compatibility check."
    )
    parser.add_argument(
        "--db-api-container",
        default="lesoft-db-api-lesoft-db-api-1",
        help="Running PostgREST container name.",
    )
    parser.add_argument(
        "--storage-container",
        default="lesoft-storage-lesoft-storage-1",
        help="Running NAS Storage Server container name.",
    )
    parser.add_argument(
        "--postgres-container",
        default="lesoft-postgres",
        help="Running PostgreSQL container name.",
    )
    args = parser.parse_args(argv)

    result = evaluate_compatibility(
        db_container=args.db_api_container,
        st_container=args.storage_container,
        pg_container=args.postgres_container,
    )
    print(result)
    return 0


if __name__ == "__main__":
    rc = 0
    try:
        rc = main()
    except SystemExit as exc:
        rc = exc.code if isinstance(exc.code, int) else 0
    except Exception:
        print(OUT_UNAVAILABLE)
        rc = 0
    sys.exit(rc)
