import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const PY_SCRIPT = path.join(ROOT, 'scripts/verify-truenas-jwt-key-compatibility.py');
const PS_RUNNER = path.join(ROOT, 'scripts/run-truenas-jwt-key-check.ps1');

function hasCommand(cmd: string, args: string[]): boolean {
    const res = spawnSync(cmd, args, { stdout: 'ignore', stderr: 'ignore' });
    return res.status === 0;
}

const HAS_PYTHON = hasCommand('python', ['--version']);
const HAS_DOCKER_ENGINE = (() => {
    const res = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf-8' });
    if (res.status !== 0) return false;
    const imgs = spawnSync('docker', ['images', '-q', 'postgrest/postgrest:v12.2.0'], { encoding: 'utf-8' });
    const pgImgs = spawnSync('docker', ['images', '-q', 'postgres:16-alpine'], { encoding: 'utf-8' });
    return Boolean(imgs.stdout?.trim()) && Boolean(pgImgs.stdout?.trim());
})();

describe('TrueNAS Effective JWT Signing-Key Compatibility Operator Tooling (Phase 1C.11)', () => {
    it('maintains valid standalone Python and PowerShell scripts with zero secrets or sudo -S', () => {
        expect(fs.existsSync(PY_SCRIPT)).toBe(true);
        expect(fs.existsSync(PS_RUNNER)).toBe(true);

        const pySrc = fs.readFileSync(PY_SCRIPT, 'utf-8');
        const psSrc = fs.readFileSync(PS_RUNNER, 'utf-8');

        // Safety checks: zero secrets, zero non-interactive sudo -S in code lines, zero unknown DB function execution
        const psCodeLines = psSrc
            .replace(/<#[\s\S]*?#>/g, '')
            .split(/\r?\n/)
            .filter((l) => !l.trim().startsWith('#'))
            .join('\n');
        expect(pySrc).not.toMatch(/eyJhbGci|sb_secret|BEGIN (RSA|EC|OPENSSH) PRIVATE KEY/i);
        expect(psCodeLines).not.toMatch(/sudo\s+-S|ConvertTo-SecureString|AsPlainText|password=/i);
        expect(pySrc).toContain('JWT_SIGNING_KEYS_MATCH');
        expect(pySrc).toContain('JWT_SIGNING_KEYS_MISMATCH');
        expect(pySrc).toContain('JWT_SIGNING_KEY_UNAVAILABLE');
        expect(pySrc).toContain('pg_db_role_setting');
        expect(pySrc).toContain('resolve_at_file_secret');
        expect(pySrc).toContain('decode_node_b64_to_utf8_bytes');

        // Line-by-line review parity: runner verifies SHA-256 and cleans remote tmp
        expect(psSrc).toContain('sha256sum');
        expect(psSrc).toContain('trap cleanup EXIT');

        if (HAS_PYTHON) {
            execFileSync('python', ['-m', 'py_compile', PY_SCRIPT], { stdio: 'pipe' });
        }
    });

    it.skipIf(!HAS_PYTHON)('handles Base64, Node Buffer parity, JWKS, @filename, INI comments, and secret-free failure paths', () => {
        const harness = `
import base64, importlib.util, json, sys, types
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("compat", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# 1. Config INI parser with inline comments & escaped strings
conf = mod.parse_postgrest_conf(b'''
# comment
db-uri = "postgres://admin:super_secret_pw@db:5432/lesoft" # inline comment
jwt-secret = "conf_key#not_comment" # trailing comment
jwt-secret-is-base64 = true # flag comment
''')
assert conf["jwt-secret"] == "conf_key#not_comment", conf
assert conf["jwt-secret-is-base64"] == "true", conf

# 2. PostgREST URI parsing with libpq fallback & percent-encoding
assert mod.parse_pg_uri("postgres://admin:pw%21%40@host:5432/lesoft") == ("admin", "lesoft")
assert mod.parse_pg_uri("host=pg user=authenticator dbname=lesoft password=secret") == ("authenticator", "lesoft")

# 3. Node Buffer.from(..., 'base64').toString('utf8') parity including U+FFFD & unpadded base64
raw_non_utf8 = bytes([0xff, 0xfe, 0x80] * 12)
b64_non_utf8 = base64.b64encode(raw_non_utf8).decode("ascii")
assert mod.decode_node_b64_to_utf8_bytes("YQ") == b"a"
assert mod.decode_postgrest_base64(b64_non_utf8) != mod.decode_node_b64_to_utf8_bytes(b64_non_utf8)

# 4. Synthetic secret must NEVER appear in stdout/stderr even on simulated docker inspect failure
secret_marker = "SYNTHETIC_SECRET_SHOULD_NEVER_LEAK_1234567890"
with patch.object(mod, "inspect_container", return_value={
    "State": {"Running": True},
    "Config": {"WorkingDir": "/", "Cmd": ["/bin/sh", "-c", "echo " + secret_marker], "Env": ["PGRST_JWT_SECRET=" + secret_marker]}
}):
    out = mod.evaluate_compatibility("db", "st", "pg")
    assert out == mod.OUT_UNAVAILABLE, out

# 5. External dotenv load in storage entrypoint fails closed
with patch.object(mod, "inspect_container", return_value={
    "State": {"Running": True},
    "Config": {"WorkingDir": "/usr/src/app", "Cmd": ["node", "nas-storage-server.js"], "Env": ["NAS_JWT_SECRET=" + secret_marker]}
}), patch.object(mod, "read_container_file", return_value=b"require('dotenv').config();"):
    status, _ = mod.resolve_nas_storage_key_bytes("st")
    assert status == mod.OUT_UNAVAILABLE, status

print("UNIT_PARITY_OK")
`;
        const res = spawnSync('python', ['-', PY_SCRIPT], {
            input: harness,
            encoding: 'utf-8',
        });
        expect(res.status).toBe(0);
        expect(res.stdout).toContain('UNIT_PARITY_OK');
        expect(res.stdout).not.toContain('SYNTHETIC_SECRET_SHOULD_NEVER_LEAK');
        expect(res.stderr).not.toContain('SYNTHETIC_SECRET_SHOULD_NEVER_LEAK');
    });

    it.skipIf(!HAS_PYTHON || !HAS_DOCKER_ENGINE)(
        'validates end-to-end against live disposable Postgres 16 + PostgREST v12.2.0 containers cleanly with zero leaked secrets',
        { timeout: 60000 },
        () => {
            const runDockerTests = `
import base64, json, os, shutil, subprocess, tempfile, time

py_script = ${JSON.stringify(PY_SCRIPT)}
net = "le1c11_vitest_net"
pg = "le1c11_vitest_pg"
db = "le1c11_vitest_db"
st = "le1c11_vitest_st"
tmp = tempfile.mkdtemp(prefix="le1c11_vit_")

def sh(args, check=True):
    return subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=check)

def invoke_cli():
    p = subprocess.run(["python", py_script, "--db-api-container", db, "--storage-container", st, "--postgres-container", pg],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert p.returncode == 0, (p.returncode, p.stderr)
    return p.stdout.strip(), p.stderr

try:
    sh(["docker", "network", "create", net])
    sh(["docker", "run", "-d", "--name", pg, "--network", net,
        "-e", "POSTGRES_USER=admin", "-e", "POSTGRES_PASSWORD=dummy_pg_pw", "-e", "POSTGRES_DB=lesoft",
        "postgres:16-alpine"])
    for _ in range(45):
        if sh(["docker", "exec", pg, "psql", "-U", "admin", "-d", "lesoft", "-c", "SELECT 1"], check=False).returncode == 0:
            break
        time.sleep(0.5)
    sh(["docker", "exec", pg, "psql", "-U", "admin", "-d", "lesoft", "-c", "CREATE ROLE web_anon NOLOGIN;"])

    dummy = "synthetic_vitest_key_32_characters_long!!"
    dummy_b64 = base64.b64encode(dummy.encode("utf-8")).decode("ascii")
    alt_key = "synthetic_mismatch_key_32_characters!!!!!"
    alt_b64 = base64.b64encode(alt_key.encode("utf-8")).decode("ascii")

    def set_st(envs):
        sh(["docker", "rm", "-f", st], check=False)
        cmd = ["docker", "run", "-d", "--name", st, "--network", net]
        for k, v in envs.items():
            cmd += ["-e", f"{k}={v}"]
        cmd += ["postgres:16-alpine", "sleep", "120"]
        sh(cmd)

    def set_db(envs, bind=False, conf_file=None):
        sh(["docker", "rm", "-f", db], check=False)
        cmd = ["docker", "run", "-d", "--name", db, "--network", net]
        if bind:
            cmd += ["-v", f"{tmp}:/cfg:ro", "-w", "/cfg"]
        for k, v in envs.items():
            cmd += ["-e", f"{k}={v}"]
        cmd += ["postgrest/postgrest:v12.2.0", "/bin/postgrest"]
        if conf_file:
            cmd += [conf_file]
        sh(cmd)

    # Case 1: Config file overridden by Env -> MATCH & zero secrets printed
    with open(os.path.join(tmp, "pgrst.conf"), "w", encoding="utf-8") as f:
        f.write('db-uri = "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft"\\n')
        f.write('db-anon-role = "web_anon"\\n')
        f.write(f'jwt-secret = "{alt_key}"\\n')
    set_st({"NAS_JWT_SECRET_B64": dummy_b64})
    set_db({"PGRST_JWT_SECRET": dummy}, bind=True, conf_file="/cfg/pgrst.conf")
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MATCH", (out, err)
    assert dummy not in out and dummy not in err and dummy_b64 not in out

    # Case 2: @filename external file with trailing newline -> MATCH
    with open(os.path.join(tmp, "sec.txt"), "wb") as f:
        f.write((dummy + "\\n").encode("utf-8"))
    set_db({"PGRST_DB_URI": "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft", "PGRST_DB_ANON_ROLE": "web_anon", "PGRST_JWT_SECRET": "@sec.txt"}, bind=True)
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MATCH", (out, err)

    # Case 3: Database role override in pg_db_role_setting wins -> MISMATCH then MATCH
    sh(["docker", "exec", pg, "psql", "-U", "admin", "-d", "lesoft", "-c", f"ALTER ROLE admin IN DATABASE lesoft SET pgrst.jwt_secret = '{alt_key}';"])
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MISMATCH", (out, err)
    set_st({"NAS_JWT_SECRET_B64": alt_b64})
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MATCH", (out, err)

    # Case 4: PGRST_DB_CONFIG=false bypasses pg_db_role_setting -> MISMATCH against alt_b64 storage (using Env dummy)
    set_db({"PGRST_DB_URI": "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft", "PGRST_DB_ANON_ROLE": "web_anon", "PGRST_DB_CONFIG": "false", "PGRST_JWT_SECRET": dummy})
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MISMATCH", (out, err)

    # Case 5: Active db-pre-config fails closed with UNAVAILABLE & zero secret leaks
    sh(["docker", "exec", pg, "psql", "-U", "admin", "-d", "lesoft", "-c", "ALTER ROLE admin IN DATABASE lesoft RESET pgrst.jwt_secret;"])
    set_db({"PGRST_DB_URI": "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft", "PGRST_DB_ANON_ROLE": "web_anon", "PGRST_DB_PRE_CONFIG": "public.unverified_fn", "PGRST_JWT_SECRET": dummy})
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEY_UNAVAILABLE", (out, err)
    assert dummy not in out and dummy not in err and "dummy_pg_pw" not in err

    # Case 6: JWKS HS256 oct -> MATCH vs RS256-only JWKS -> MISMATCH
    k_u = base64.urlsafe_b64encode(dummy.encode("utf-8")).rstrip(b"=").decode("ascii")
    set_st({"NAS_JWT_SECRET_B64": dummy_b64})
    set_db({"PGRST_DB_URI": "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft", "PGRST_DB_ANON_ROLE": "web_anon", "PGRST_JWT_SECRET": json.dumps({"keys": [{"kty": "oct", "alg": "HS256", "k": k_u}]})})
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MATCH", (out, err)
    set_db({"PGRST_DB_URI": "postgres://admin:dummy_pg_pw@le1c11_vitest_pg:5432/lesoft", "PGRST_DB_ANON_ROLE": "web_anon", "PGRST_JWT_SECRET": json.dumps({"keys": [{"kty": "RSA", "alg": "RS256", "n": "abc", "e": "AQAB"}]})})
    out, err = invoke_cli()
    assert out == "JWT_SIGNING_KEYS_MISMATCH", (out, err)

    print("DOCKER_E2E_COMPAT_PASS")
finally:
    for c in (db, st, pg):
        sh(["docker", "rm", "-f", c], check=False)
    sh(["docker", "network", "rm", net], check=False)
    shutil.rmtree(tmp, ignore_errors=True)
`;
            const res = spawnSync('python', ['-'], {
                input: runDockerTests,
                encoding: 'utf-8',
                timeout: 55000,
            });
            expect(res.status, res.stderr || res.stdout).toBe(0);
            expect(res.stdout).toContain('DOCKER_E2E_COMPAT_PASS');
        }
    );
});
