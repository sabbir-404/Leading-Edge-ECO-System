import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'reconcile-supabase-export.py');

// Synthetic 60-char bcrypt hashes ($2b$10$ + 53 chars) - never real credentials.
const SYNTHETIC_HASH_A = '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
const SYNTHETIC_HASH_B = '$2a$10$1234567890123456789012OOOOOOOOOOOOOOOOOOOOOOOOOOOOOOO';
const SYNTHETIC_HASH_C = '$2y$10$zzzzzzzzzzzzzzzzzzzzzzYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY';

type PythonInvocation = { command: string; prefixArgs: string[] };

let cachedPython: PythonInvocation | null = null;

function resolvePythonInterpreter(): PythonInvocation {
    if (cachedPython) return cachedPython;
    const candidates: PythonInvocation[] = process.platform === 'win32'
        ? [
            { command: 'python', prefixArgs: [] },
            { command: 'py', prefixArgs: ['-3'] },
            { command: 'python3', prefixArgs: [] },
        ]
        : [
            { command: 'python3', prefixArgs: [] },
            { command: 'python', prefixArgs: [] },
        ];

    for (const candidate of candidates) {
        try {
            const ver = execFileSync(candidate.command, [...candidate.prefixArgs, '--version'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
            if (/^Python 3\./i.test(ver)) {
                cachedPython = candidate;
                return candidate;
            }
        } catch {
            // Try next candidate.
        }
    }

    throw new Error(
        `Python 3 interpreter not found on PATH (tried: ${candidates.map((c) => [c.command, ...c.prefixArgs].join(' ')).join(', ')}). Install Python 3.10+ to run reconcile-auth-import security tests.`
    );
}

function runPython(code: string, envExtra: Record<string, string> = {}): string {
    const py = resolvePythonInterpreter();
    return execFileSync(py.command, [...py.prefixArgs, '-c', code], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, ...envExtra },
    });
}

describe('reconcile-supabase-export.py Option A auth.users hash import', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'le-reconcile-auth-'));
        fs.mkdirSync(path.join(tempDir, 'tables'), { recursive: true });
        fs.writeFileSync(path.join(tempDir, 'tables', 'groups.json'), '[]', 'utf8');
        fs.writeFileSync(path.join(tempDir, 'tables', 'user_groups.json'), '[]', 'utf8');
        fs.writeFileSync(
            path.join(tempDir, 'tables', 'users.json'),
            JSON.stringify([
                {
                    id: 99,
                    username: 'akib',
                    email: 'akib@leadingedge.com.bd',
                    role: 'staff',
                    group_id: null,
                    is_active: true,
                    password_hash: 'managed_by_supabase_auth',
                },
            ]),
            'utf8',
        );
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('1. Imports valid bcrypt hashes from JSON/CSV strictly by lowercase email without touching is_active or existing hashes', () => {
        const jsonExport = path.join(tempDir, 'auth_export.json');
        fs.writeFileSync(
            jsonExport,
            JSON.stringify({
                rows: [
                    { email: 'TANVEER@LeadingEdge.com.bd', encrypted_password: SYNTHETIC_HASH_A },
                    { email: 'aminul@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_B },
                    { email: 'admin@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_C },
                    { email: 'akib@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_C },
                ],
            }),
            'utf8',
        );

        const py = `
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

hashes, meta = mod.load_auth_users_export(Path(r"${jsonExport}"))
tn = {
    "groups": [],
    "user_groups": [],
    "users": [
        {"id": 1, "username": "admin", "email": "admin@leadingedge.com.bd", "is_active": True, "has_bcrypt": True},
        {"id": 2, "username": "tanveer", "email": "tanveer@leadingedge.com.bd", "is_active": True, "has_bcrypt": False},
        {"id": 3, "username": "aminul", "email": "aminul@leadingedge.com.bd", "is_active": False, "has_bcrypt": False},
    ],
    "billing_customers": [],
    "units": [], "stock_groups": [], "ledgers": [], "products": [], "bills": [],
    "make_products": [], "make_costing_requests": [], "make_costing_request_items": [],
    "make_orders": [], "make_order_payments": [], "make_order_updates": [],
    "permission_levels": [], "system_audit_log": [],
}
sql_text, summary = mod.generate_reconciliation_sql(
    Path(r"${tempDir}"), tn, dry_run=True, auth_hashes_by_email=hashes, require_active_auth_coverage=True
)
print(json.dumps({"sql": sql_text, "summary": summary, "meta": meta}))
`;

        const result = JSON.parse(runPython(py));
        expect(result.meta.valid_hash_emails).toBe(4);
        expect(result.summary.auth_import.matched_active_usernames).toEqual(['tanveer']);
        expect(result.summary.auth_import.matched_inactive_usernames).toEqual(['aminul']);
        expect(result.summary.auth_import.skipped_existing_bcrypt).toEqual(['admin']);
        expect(result.summary.auth_import.unmatched_active_tn_users).toEqual([]);

        // Summary metadata must never contain secret hash material
        const serializedSummary = JSON.stringify({ summary: result.summary, meta: result.meta });
        expect(serializedSummary).not.toContain(SYNTHETIC_HASH_A);
        expect(serializedSummary).not.toContain(SYNTHETIC_HASH_B);
        expect(serializedSummary).not.toContain(SYNTHETIC_HASH_C);

        // Generated SQL updates placeholder-only rows, inserts missing akib with imported hash, never flips is_active or admin
        expect(result.sql).toContain(
            `UPDATE public.users SET password_hash = '${SYNTHETIC_HASH_A}' WHERE id = 2 AND password_hash = 'managed_by_supabase_auth';`,
        );
        expect(result.sql).toContain(
            `UPDATE public.users SET password_hash = '${SYNTHETIC_HASH_B}' WHERE id = 3 AND password_hash = 'managed_by_supabase_auth';`,
        );
        expect(result.sql).not.toContain('WHERE id = 1');
        expect(result.sql).not.toMatch(/SET[^;]*is_active/i);
        expect(result.sql).toContain(SYNTHETIC_HASH_C);
        expect(result.sql).toContain('ROLLBACK;');

        // Also confirm CSV loading with UTF-8 BOM
        const csvExport = path.join(tempDir, 'auth_export.csv');
        fs.writeFileSync(
            csvExport,
            `\uFEFFemail,encrypted_password\nPROSHANTO@leadingedge.com.bd,${SYNTHETIC_HASH_A}\nempty_pw@leadingedge.com.bd,\n`,
            'utf8',
        );
        const csvRes = JSON.parse(
            runPython(`
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
hashes, meta = mod.load_auth_users_export(Path(r"${csvExport}"))
print(json.dumps({"keys": list(hashes.keys()), "meta": meta}))
`),
        );
        expect(csvRes.keys).toEqual(['proshanto@leadingedge.com.bd']);
        expect(csvRes.meta.ignored_empty_hash_emails).toEqual(['empty_pw@leadingedge.com.bd']);
    });

    it('2. Fails closed on malformed non-bcrypt hashes, conflicting duplicates, and uncovered active users', () => {
        const badHashFile = path.join(tempDir, 'bad_hash.json');
        fs.writeFileSync(
            badHashFile,
            JSON.stringify([{ email: 'tanveer@leadingedge.com.bd', encrypted_password: 'not-a-valid-bcrypt-hash' }]),
            'utf8',
        );
        expect(() =>
            runPython(`
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.load_auth_users_export(Path(r"${badHashFile}"))
`),
        ).toThrow(/invalid or non-bcrypt hash/i);

        const dupConflictFile = path.join(tempDir, 'dup_conflict.json');
        fs.writeFileSync(
            dupConflictFile,
            JSON.stringify([
                { email: 'tanveer@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_A },
                { email: 'TANVEER@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_B },
            ]),
            'utf8',
        );
        expect(() =>
            runPython(`
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
mod.load_auth_users_export(Path(r"${dupConflictFile}"))
`),
        ).toThrow(/Conflicting duplicate email/i);

        expect(() =>
            runPython(`
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
tn = {
    "groups": [], "user_groups": [],
    "users": [{"id": 2, "username": "tanveer", "email": "tanveer@leadingedge.com.bd", "is_active": True, "has_bcrypt": False}],
    "billing_customers": [], "units": [], "stock_groups": [], "ledgers": [], "products": [], "bills": [],
    "make_products": [], "make_costing_requests": [], "make_costing_request_items": [],
    "make_orders": [], "make_order_payments": [], "make_order_updates": [],
    "permission_levels": [], "system_audit_log": [],
}
mod.generate_reconciliation_sql(Path(r"${tempDir}"), tn, dry_run=True, auth_hashes_by_email={}, require_active_auth_coverage=True)
`),
        ).toThrow(/missing Option A bcrypt coverage/i);
    });

    it('3. Leaves inactive accounts like aminul password_hash untouched when skip_inactive_users=True', () => {
        const jsonExport = path.join(tempDir, 'auth_export_skip_inactive.json');
        fs.writeFileSync(
            jsonExport,
            JSON.stringify({
                rows: [
                    { email: 'tanveer@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_A },
                    { email: 'aminul@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_B },
                    { email: 'akib@leadingedge.com.bd', encrypted_password: SYNTHETIC_HASH_C },
                ],
            }),
            'utf8',
        );

        const py = `
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location("rec", r"${SCRIPT_PATH}")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

hashes, _ = mod.load_auth_users_export(Path(r"${jsonExport}"))
tn = {
    "groups": [],
    "user_groups": [],
    "users": [
        {"id": 2, "username": "tanveer", "email": "tanveer@leadingedge.com.bd", "is_active": True, "has_bcrypt": False},
        {"id": 8, "username": "aminul", "email": "aminul@leadingedge.com.bd", "is_active": False, "has_bcrypt": False},
    ],
    "billing_customers": [], "units": [], "stock_groups": [], "ledgers": [], "products": [], "bills": [],
    "make_products": [], "make_costing_requests": [], "make_costing_request_items": [],
    "make_orders": [], "make_order_payments": [], "make_order_updates": [],
    "permission_levels": [], "system_audit_log": [],
}
sql_text, summary = mod.generate_reconciliation_sql(
    Path(r"${tempDir}"),
    tn,
    dry_run=True,
    auth_hashes_by_email=hashes,
    require_active_auth_coverage=True,
    skip_inactive_users=True,
)
print(json.dumps({"sql": sql_text, "summary": summary}))
`;
        const result = JSON.parse(runPython(py));
        expect(result.summary.auth_import.matched_active_usernames).toEqual(['tanveer']);
        expect(result.summary.auth_import.matched_inactive_usernames).toEqual([]);
        expect(result.summary.auth_import.skipped_inactive_usernames).toEqual(['aminul']);
        expect(result.sql).toContain(
            `UPDATE public.users SET password_hash = '${SYNTHETIC_HASH_A}' WHERE id = 2 AND password_hash = 'managed_by_supabase_auth';`,
        );
        expect(result.sql).not.toContain('WHERE id = 8');
        expect(result.sql).not.toContain(SYNTHETIC_HASH_B);
    });

    it('4. Uploads missing storage files cleanly via --storage-only --storage-jwt-stdin without double-prefixing buckets', async () => {
        const storageRoot = path.join(tempDir, 'storage', 'make-order-files');
        fs.mkdirSync(path.join(storageRoot, 'make-catalog', 'blueprints'), { recursive: true });
        fs.mkdirSync(path.join(storageRoot, 'make-order-files', 'requestions', '14', 'request'), { recursive: true });
        fs.writeFileSync(path.join(storageRoot, 'make-catalog', 'blueprints', 'draw.pdf'), '%PDF-1.4\n', 'utf8');
        fs.writeFileSync(
            path.join(storageRoot, 'make-order-files', 'requestions', '14', 'request', 'HD.psd'),
            '8BPS\x00\x01' + '\x00'.repeat(24),
            'utf8',
        );

        const seenUploads: Array<{ subfolder: string; auth: string; len: number }> = [];
        const srv = http.createServer((req, res) => {
            if (req.method === 'HEAD') {
                res.statusCode = 404;
                res.end();
                return;
            }
            if (req.method === 'POST' && req.url === '/upload') {
                const chunks: Buffer[] = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    seenUploads.push({
                        subfolder: String(req.headers['x-subfolder'] || ''),
                        auth: String(req.headers.authorization || ''),
                        len: Buffer.concat(chunks).length,
                    });
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ success: true }));
                });
                return;
            }
            res.statusCode = 404;
            res.end();
        });

        await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
        try {
            const addr = srv.address();
            if (!addr || typeof addr === 'string') throw new Error('Expected TCP port');
            const py = resolvePythonInterpreter();
            const loopbackEnv = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
            delete loopbackEnv.HTTP_PROXY;
            delete loopbackEnv.http_proxy;
            delete loopbackEnv.HTTPS_PROXY;
            delete loopbackEnv.https_proxy;
            const out = await new Promise<string>((resolve, reject) => {
                const child = spawn(
                    py.command,
                    [
                        ...py.prefixArgs,
                        SCRIPT_PATH,
                        '--storage-only',
                        '--export-dir',
                        tempDir,
                        '--storage-url',
                        `http://127.0.0.1:${addr.port}`,
                        '--storage-jwt-stdin',
                    ],
                    { cwd: REPO_ROOT, env: loopbackEnv, stdio: ['pipe', 'pipe', 'pipe'] },
                );
                let stdout = '';
                let stderr = '';
                child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
                child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
                child.on('error', reject);
                child.on('close', (code) => {
                    if (code === 0) resolve(stdout);
                    else reject(new Error(`python exited ${code}: ${stderr || stdout}`));
                });
                child.stdin.end('synthetic.jwt.token');
            });
            const parsed = JSON.parse(out);
            expect(parsed.mode).toBe('STORAGE_ONLY');
            expect(parsed.storage.uploaded).toBe(2);
            expect(parsed.storage.failed).toBe(0);
            expect(seenUploads.map((u) => u.subfolder).sort()).toEqual([
                'make-catalog/blueprints',
                'make-order-files/requestions/14/request',
            ]);
            expect(seenUploads.every((u) => u.auth === 'Bearer synthetic.jwt.token')).toBe(true);
        } finally {
            await new Promise<void>((resolve) => srv.close(() => resolve()));
        }
    });
});
