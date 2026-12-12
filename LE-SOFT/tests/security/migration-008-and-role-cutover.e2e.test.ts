/**
 * @vitest-environment node
 *
 * End-to-End Empirical Validation:
 *   - Fresh Nov 18 Production Backup Restore + Migration 007 + Migration 008
 *   - PostgREST v12.2.0 Role Cutover Dry Run (admin -> non-superuser authenticator + web_anon)
 *   - Scoped Admin RPCs Matrix & Security Boundaries with ZERO desktop service_role key
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';

const require = createRequire(import.meta.url);
const {
    assertValidPostgrestJwtNotOperatorToken,
    isOpaqueOperatorSessionToken,
    mintWorkstationNasJwt,
} = require('../../scripts/mint-workstation-nas-jwt.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const MIGRATION_007_CANDIDATES = [
    path.resolve(PROJECT_ROOT, 'database/postgresql/migrations/007_transitional_postgrest_security.sql'),
    path.resolve(PROJECT_ROOT, '../..', 'Leading-Edge-integration/LE-SOFT/database/postgresql/migrations/007_transitional_postgrest_security.sql'),
];
const MIGRATION_007_PATH = MIGRATION_007_CANDIDATES.find((p) => fs.existsSync(p)) || '';
const MIGRATION_008_PATH = path.resolve(PROJECT_ROOT, 'database/postgresql/migrations/008_scoped_admin_rpcs.sql');
const BACKUP_DIR = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'LE-SOFT',
    'Phase1C3Backups',
    '20261118_170145'
);
const DUMP_PATH = path.join(BACKUP_DIR, 'lesoft_production_backup_20261118_170145.dump');
const GLOBALS_PATH = path.join(BACKUP_DIR, 'lesoft_globals_20261118_170145.sql');

function hasDockerEngine(): boolean {
    const res = spawnSync('docker', ['info'], { stdio: 'ignore', windowsHide: true });
    return res.status === 0;
}

const HAS_DOCKER = hasDockerEngine();
const HAS_ASSETS = Boolean(MIGRATION_007_PATH)
    && fs.existsSync(MIGRATION_008_PATH)
    && fs.existsSync(DUMP_PATH)
    && fs.existsSync(GLOBALS_PATH);

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

function signHs256Jwt(secret: string, payload: Record<string, any>): string {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
    return `${hdr}.${body}.${sig}`;
}

async function waitForPostgrest(baseUrl: string, bearerJwt: string, timeoutMs = 20000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${baseUrl}/make_products?select=id&limit=1`, {
                headers: { Authorization: `Bearer ${bearerJwt}` },
            });
            if (res.status === 200) return;
        } catch { }
        await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error(`PostgREST at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function rpcCall(baseUrl: string, jwt: string | null, fn: string, payload: Record<string, any>) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    const res = await fetch(`${baseUrl}/rpc/${fn}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, data: json };
}

describe.skipIf(!HAS_DOCKER || !HAS_ASSETS)('Migration 008 Scoped Admin RPCs & PostgREST Role Cutover (Nov 18 Production Clone)', () => {
    const runId = crypto.randomBytes(4).toString('hex');
    const netName = `lesoft-m008-net-${runId}`;
    const pgContainer = `lesoft-m008-pg-${runId}`;
    const pgrstContainer = `lesoft-m008-pgrst-${runId}`;
    const pgrstCutoverContainer = `lesoft-m008-pgrst-auth-${runId}`;
    const jwtSecret = `test_jwt_secret_for_m008_cutover_${runId}_min32chars`;
    const superPass = 'Sup3r!Pass#2026';
    const adminPass = 'Adm1n!Pass#2026';
    const opPass = 'Op3r!Pass#2026';
    // Include URL-reserved characters to prove RFC 3986 percent-encoding in PGRST_DB_URI works end-to-end
    const authPass = `Auth@${runId}#Pw%/+?=2026!`;

    let pgrstPort = 0;
    let baseUrl = '';
    let nasAuthJwt = '';
    let webAnonJwt = '';
    let pgPort = 0;

    let seededSuperId = 0;
    let seededAdminId = 0;
    let seededOperatorId = 0;
    let seededCustomerId = 0;
    let seededLinkedOperatorId = 0;

    function dockerExecPsql(sql: string, user = 'admin', db = 'lesoft'): string {
        return execFileSync(
            'docker',
            ['exec', '-i', pgContainer, 'psql', '-q', '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', '-At', '-c', sql],
            { encoding: 'utf8', windowsHide: true }
        ).trim();
    }

    beforeAll(async () => {
        pgrstPort = await getFreePort();
        pgPort = await getFreePort();
        baseUrl = `http://127.0.0.1:${pgrstPort}`;
        const now = Math.floor(Date.now() / 1000);
        nasAuthJwt = signHs256Jwt(jwtSecret, { role: 'nas_authenticated', iat: now, exp: now + 7200 });
        webAnonJwt = signHs256Jwt(jwtSecret, { role: 'web_anon', iat: now, exp: now + 7200 });

        execFileSync('docker', ['network', 'create', netName], { stdio: 'ignore', windowsHide: true });
        execFileSync('docker', [
            'run', '-d',
            '--name', pgContainer,
            '--network', netName,
            '--network-alias', 'pg',
            '-p', `127.0.0.1:${pgPort}:5432`,
            '-e', 'POSTGRES_USER=admin',
            '-e', 'POSTGRES_PASSWORD=pg_test_admin_pw',
            '-e', 'POSTGRES_DB=lesoft',
            '-v', `${BACKUP_DIR}:/backup:ro`,
            'postgres:16-alpine',
        ], { stdio: 'ignore', windowsHide: true });

        // Wait for PG readiness (ensure initdb restart window has completely settled)
        for (let i = 0; i < 60; i++) {
            const ready = spawnSync('docker', ['exec', pgContainer, 'psql', '-U', 'admin', '-d', 'lesoft', '-c', 'SELECT 1;'], {
                stdio: 'ignore', windowsHide: true,
            });
            if (ready.status === 0) break;
            await new Promise((r) => setTimeout(r, 400));
        }

        // Restore exact Nov 18 globals + production dump (matching Phase 1C.6)
        const globalsSql = fs.readFileSync(GLOBALS_PATH, 'utf8')
            .split(/\r?\n/)
            .filter((line) => !/^CREATE ROLE admin\b/i.test(line.trim()) && !/^ALTER ROLE admin\b/i.test(line.trim()))
            .join('\n');
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'admin', '-d', 'postgres'], {
            input: globalsSql,
            stdio: ['pipe', 'ignore', 'ignore'],
            windowsHide: true,
        });
        execFileSync('docker', [
            'exec', pgContainer,
            'pg_restore', '-U', 'admin', '-d', 'lesoft', '--no-owner', '--role=admin',
            '/backup/lesoft_production_backup_20261118_170145.dump',
        ], { stdio: 'ignore', windowsHide: true });

        // Sec 2 Pre-Flight Verification: database identity, PG 16 version, active role, and forced ROLLBACK check
        const preflight = dockerExecPsql(`
            SELECT current_database() || '|' || current_user || '|' || substring(version() from 'PostgreSQL ([0-9]+\\.[0-9]+)')
                   || '|' || (to_regclass('public.erp_schema_migrations') IS NOT NULL)::text
                   || '|' || (to_regprocedure('public.erp_authenticate_operator(text,text,text,text,text)') IS NOT NULL)::text;
        `);
        expect(preflight).toMatch(/^lesoft\|admin\|16\.[0-9]+\|(true|false)\|false$/);

        // Wrap Migration 008 in ROLLBACK instead of COMMIT to prove transactional rollback leaves zero partial objects
        const m007 = fs.readFileSync(MIGRATION_007_PATH, 'utf8');
        const m008 = fs.readFileSync(MIGRATION_008_PATH, 'utf8');
        const m008RollbackPreview = m008.replace(/\bCOMMIT;\s*$/i, 'ROLLBACK;');
        expect(m008RollbackPreview).not.toBe(m008);
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: m007, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: m008RollbackPreview, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        const postRollbackFn = dockerExecPsql(`SELECT (to_regprocedure('public.erp_authenticate_operator(text,text,text,text,text)') IS NOT NULL)::text;`);
        expect(postRollbackFn).toBe('false');

        // Apply Migration 008 forward TWICE to prove forward application & strict idempotency
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: m008, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        execFileSync('docker', ['exec', '-i', pgContainer, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'admin', '-d', 'lesoft'], {
            input: m008, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        const postCommitFn = dockerExecPsql(`SELECT (to_regprocedure('public.erp_authenticate_operator(text,text,text,text,text)') IS NOT NULL)::text;`);
        expect(postCommitFn).toBe('true');

        // Seed disposable test actors using real bcryptjs $2b$ hashes + test customer
        const hSuper = await bcrypt.hash(superPass, 10);
        const hAdmin = await bcrypt.hash(adminPass, 10);
        const hOp = await bcrypt.hash(opPass, 10);

        seededSuperId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('m008_super', '${hSuper}', 'M008 Super', 'superadmin', 'm008_super@test.local', 1)
            RETURNING id;
        `));
        seededAdminId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('m008_admin', '${hAdmin}', 'M008 Admin', 'admin', 'm008_admin@test.local', 1)
            RETURNING id;
        `));
        seededOperatorId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('m008_operator', '${hOp}', 'M008 Operator', 'operator', 'm008_op@test.local', 1)
            RETURNING id;
        `));
        seededLinkedOperatorId = Number(dockerExecPsql(`
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES ('m008_linked_op', '${hOp}', 'M008 Linked Op', 'operator', 'm008_linked@test.local', 1)
            RETURNING id;
        `));
        dockerExecPsql(`
            INSERT INTO public.notifications (title, message, sender_id, recipient_id)
            VALUES ('Test Note', 'Linked child row', ${seededLinkedOperatorId}, ${seededOperatorId});
            INSERT INTO public.device_sessions (device_id, device_name, platform, app_version, username)
            VALUES ('DEV-TEST-001', 'Pilot Workstation', 'win32', '1.9.2-rc.1', 'm008_super');
        `);
        seededCustomerId = Number(dockerExecPsql(`
            INSERT INTO public.billing_customers (name, phone, email)
            VALUES ('Disposable Cutover Customer', '01700009999', 'cust@test.local')
            RETURNING id;
        `));

        // Set authenticator password for non-superuser PostgREST cutover rehearsal (Sec 4)
        dockerExecPsql(`ALTER ROLE authenticator WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${authPass}';`);

        // Stage 1: Launch PostgREST initially as superuser admin (pre-cutover parity check)
        execFileSync('docker', [
            'run', '-d',
            '--name', pgrstContainer,
            '--network', netName,
            '-p', `127.0.0.1:${pgrstPort}:3000`,
            '-e', 'PGRST_DB_URI=postgres://admin:pg_test_admin_pw@pg:5432/lesoft',
            '-e', 'PGRST_DB_SCHEMA=public',
            '-e', 'PGRST_DB_ANON_ROLE=web_anon',
            '-e', `PGRST_JWT_SECRET=${jwtSecret}`,
            'postgrest/postgrest:v12.2.0',
        ], { stdio: 'ignore', windowsHide: true });

        await waitForPostgrest(baseUrl, nasAuthJwt);
    }, 90000);

    afterAll(() => {
        for (const c of [pgrstCutoverContainer, pgrstContainer, pgContainer]) {
            spawnSync('docker', ['rm', '-f', c], { stdio: 'ignore', windowsHide: true });
        }
        spawnSync('docker', ['network', 'rm', netName], { stdio: 'ignore', windowsHide: true });
    });

    it('1. Pre-cutover PostgREST & 007/008 baseline blocks anon, direct password_hash reads, and unauthenticated RPC execution', async () => {
        // Unauthenticated HTTP request (uses web_anon) must be rejected (401/403)
        const unauthRes = await fetch(`${baseUrl}/make_products?select=id&limit=1`);
        expect([401, 403]).toContain(unauthRes.status);

        const webAnonTableRes = await fetch(`${baseUrl}/make_products?select=id&limit=1`, {
            headers: { Authorization: `Bearer ${webAnonJwt}` },
        });
        expect([401, 403]).toContain(webAnonTableRes.status);

        // Even with nas_authenticated JWT, direct password_hash SELECT and direct users/user_groups writes are blocked by 007
        const pwColRes = await fetch(`${baseUrl}/users?select=id,password_hash&limit=1`, {
            headers: { Authorization: `Bearer ${nasAuthJwt}` },
        });
        expect(pwColRes.status).toBe(403);

        const directGroupWrite = await fetch(`${baseUrl}/user_groups`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${nasAuthJwt}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Rogue Group' }),
        });
        expect(directGroupWrite.status).toBe(403);

        // Unauthenticated or web_anon RPC calls fail closed
        const anonRpc = await rpcCall(baseUrl, null, 'erp_create_user', {
            p_session_token: 'fake', p_username: 'x', p_password: 'password123',
        });
        expect([401, 403]).toContain(anonRpc.status);

        // Valid nas_authenticated JWT with missing/forged session token fails closed (403)
        const forgedRpc = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
            p_session_token: 'forged_token_00000000000000000000000000000000',
            p_username: 'rogue',
            p_password: 'password123',
            p_role: 'superadmin',
        });
        expect(forgedRpc.status).toBe(403);
    });

    it('2. Section 4 PostgREST Role Cutover Rehearsal (admin -> non-superuser authenticator) preserves all workflows & supports rollback', async () => {
        // Verify authenticator role privileges & memberships in PG before cutover
        const authInfo = dockerExecPsql(`
            SELECT rolsuper::text || '|' || rolinherit::text || '|' || rolcanlogin::text
            FROM pg_roles WHERE rolname = 'authenticator';
        `);
        expect(authInfo).toBe('false|false|true');

        const memberships = dockerExecPsql(`
            SELECT string_agg(r.rolname, ',' ORDER BY r.rolname)
            FROM pg_auth_members m
            JOIN pg_roles r ON r.oid = m.roleid
            JOIN pg_roles mem ON mem.oid = m.member
            WHERE mem.rolname = 'authenticator';
        `);
        expect(memberships).toContain('nas_authenticated');
        expect(memberships).toContain('web_anon');

        // Sec 3 Empirical Distinction: SIGUSR1 reloads schema/config cache ONLY; it does NOT change PGRST_DB_URI role
        execFileSync('docker', ['kill', '-s', 'USR1', pgrstContainer], { stdio: 'ignore', windowsHide: true });
        await new Promise((r) => setTimeout(r, 300));
        await waitForPostgrest(baseUrl, nasAuthJwt);
        const preCutoverSession = dockerExecPsql(`
            SELECT usename || '|' || application_name
            FROM pg_stat_activity
            WHERE application_name LIKE 'PostgREST%'
            LIMIT 1;
        `);
        expect(preCutoverSession).toContain('admin|PostgREST');

        // Cut over PostgREST via container recreation with RFC 3986 percent-encoded PGRST_DB_URI -> non-superuser authenticator
        execFileSync('docker', ['rm', '-f', pgrstContainer], { stdio: 'ignore', windowsHide: true });
        execFileSync('docker', [
            'run', '-d',
            '--name', pgrstCutoverContainer,
            '--network', netName,
            '-p', `127.0.0.1:${pgrstPort}:3000`,
            '-e', `PGRST_DB_URI=postgres://authenticator:${encodeURIComponent(authPass)}@pg:5432/lesoft`,
            '-e', 'PGRST_DB_SCHEMA=public',
            '-e', 'PGRST_DB_ANON_ROLE=web_anon',
            '-e', `PGRST_JWT_SECRET=${jwtSecret}`,
            'postgrest/postgrest:v12.2.0',
        ], { stdio: 'ignore', windowsHide: true });

        await waitForPostgrest(baseUrl, nasAuthJwt);

        // Verify live PostgreSQL backend session uses non-superuser authenticator (never admin), plus current_user/session_user
        const activeSession = dockerExecPsql(`
            SELECT usename || '|' || application_name
            FROM pg_stat_activity
            WHERE application_name LIKE 'PostgREST%'
            LIMIT 1;
        `);
        expect(activeSession).toContain('authenticator|PostgREST');
        expect(activeSession).not.toContain('admin|');
        const directSessionCheck = dockerExecPsql(`
            SET ROLE authenticator;
            SELECT current_user || '|' || session_user;
            RESET ROLE;
        `).split(/\r?\n/).pop();
        expect(directSessionCheck).toBe('authenticator|admin');

        // Verify SIGUSR1 also reloads schema cache cleanly on the recreated authenticator container
        execFileSync('docker', ['kill', '-s', 'USR1', pgrstCutoverContainer], { stdio: 'ignore', windowsHide: true });
        await waitForPostgrest(baseUrl, nasAuthJwt);
    }, 30000);

    it('3. Migration 008 Scoped Admin RPCs Matrix & WordPress compatibility run end-to-end on authenticator without service_role', async () => {
        // WordPress portal_authenticate_staff continues working (normalizes $2b$ -> $2a$)
        const wpAuth = await rpcCall(baseUrl, nasAuthJwt, 'portal_authenticate_staff', {
            p_login: 'm008_operator', p_password: opPass, p_client_ip: '127.0.0.1', p_gateway_ip: '127.0.0.1',
        });
        expect(wpAuth.status).toBe(200);
        expect(Array.isArray(wpAuth.data) ? wpAuth.data[0]?.username : wpAuth.data?.username).toBe('m008_operator');

        // Login as Operator -> gets volatile session token (no password_hash returned; hashed on disk/DB only)
        const opLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_operator', p_password: opPass, p_device_id: 'DEV-OP', p_device_type: 'PC',
        });
        expect(opLogin.status).toBe(200);
        expect(opLogin.data.session_token).toMatch(/^[0-9a-f]{64}$/);
        expect(opLogin.data.user.password_hash).toBeUndefined();
        const opToken = opLogin.data.session_token;

        // Verify session token is NOT stored plaintext in DB
        const rawStoredCount = dockerExecPsql(`SELECT COUNT(*) FROM le_portal_private.erp_operator_sessions WHERE token_hash = '${opToken}';`);
        expect(rawStoredCount).toBe('0');

        // Operator CANNOT call admin RPCs (all 403), but CAN update own display name
        const opSelfRename = await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opToken, p_user_id: seededOperatorId, p_full_name: 'Renamed Operator Self',
        });
        expect(opSelfRename.status).toBe(200);

        const opEscalateRole = await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opToken, p_user_id: seededOperatorId, p_role: 'superadmin',
        });
        expect(opEscalateRole.status).toBe(403);

        const opCreate = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
            p_session_token: opToken, p_username: 'unauthorized_user', p_password: 'password123',
        });
        expect(opCreate.status).toBe(403);

        const opDelCust = await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_billing_customer', {
            p_session_token: opToken, p_customer_id: seededCustomerId,
        });
        expect(opDelCust.status).toBe(403);

        // Login as Admin & Superadmin
        const admLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_admin', p_password: adminPass, p_device_id: 'DEV-ADM', p_device_type: 'PC',
        });
        expect(admLogin.status).toBe(200);
        const admToken = admLogin.data.session_token;

        const supLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_super', p_password: superPass, p_device_id: 'DEV-SUP', p_device_type: 'PC',
        });
        expect(supLogin.status).toBe(200);
        const supToken = supLogin.data.session_token;

        // Admin verifies own password via pgcrypto
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_verify_admin_password', { p_session_token: admToken, p_password: adminPass })).data).toBe(true);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_verify_admin_password', { p_session_token: admToken, p_password: 'wrong' })).data).toBe(false);

        // Admin creates operator, cannot create superadmin, cannot read device_sessions, cannot delete self, can delete linked operator
        const createBadSuper = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
            p_session_token: admToken, p_username: 'bad_super', p_password: 'password123', p_role: 'superadmin',
        });
        expect(createBadSuper.status).toBe(403);

        const createGoodOp = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
            p_session_token: admToken, p_username: 'created_via_008', p_password: 'NewOp#Password', p_role: 'operator',
        });
        expect(createGoodOp.status).toBe(200);
        const newUserId = createGoodOp.data.id;

        // Newly created user authenticates cleanly via pgcrypto without Supabase service_role
        const newOpLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'created_via_008', p_password: 'NewOp#Password',
        });
        expect(newOpLogin.status).toBe(200);

        // Change password cleanly & verify old fails / new works
        const chgPw = await rpcCall(baseUrl, nasAuthJwt, 'erp_change_user_password', {
            p_session_token: newOpLogin.data.session_token, p_target_user_id: newUserId, p_current_password: 'NewOp#Password', p_new_password: 'Updated#Password2',
        });
        expect(chgPw.status).toBe(200);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', { p_login: 'created_via_008', p_password: 'NewOp#Password' })).status).toBe(403);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', { p_login: 'created_via_008', p_password: 'Updated#Password2' })).status).toBe(200);

        // Admin cannot delete self or delete superadmin, CAN delete linked operator
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user', { p_session_token: admToken, p_target_user_id: seededAdminId })).status).toBe(400);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user', { p_session_token: admToken, p_target_user_id: seededSuperId })).status).toBe(403);
        const delLinked = await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user', { p_session_token: admToken, p_target_user_id: seededLinkedOperatorId });
        expect(delLinked, `erp_delete_user(seededLinkedOperatorId) failed: ${JSON.stringify(delLinked)}`).toMatchObject({ status: 200 });
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user', { p_session_token: admToken, p_target_user_id: newUserId })).status).toBe(200);

        // User group CRUD under 008
        const grpCreate = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user_group', {
            p_session_token: admToken, p_name: 'QA Audit Group', p_description: 'Scoped CRUD', p_permissions: { can_create_order: true },
        });
        expect(grpCreate.status).toBe(200);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user_group', {
            p_session_token: admToken, p_group_id: grpCreate.data.id, p_description: 'Updated',
        })).status).toBe(200);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user_group', {
            p_session_token: admToken, p_group_id: grpCreate.data.id,
        })).status).toBe(200);

        // Admin deletes billing customer safely via 008 RPC
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_billing_customer', {
            p_session_token: admToken, p_customer_id: seededCustomerId,
        })).status).toBe(200);

        // Session kick invalidates operator's existing volatile token immediately
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_kick_user_session', {
            p_session_token: admToken, p_target_user_id: seededOperatorId,
        })).status).toBe(200);
        const kickedFollowUp = await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opToken, p_user_id: seededOperatorId, p_full_name: 'After Kick Attempt',
        });
        expect(kickedFollowUp.status).toBe(403);

        // Superadmin-only device_sessions & clear-section policy (immutable ledger protected)
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_get_device_sessions', { p_session_token: admToken })).status).toBe(403);
        const supDevSessions = await rpcCall(baseUrl, nasAuthJwt, 'erp_get_device_sessions', { p_session_token: supToken });
        expect(supDevSessions.status).toBe(200);
        expect(supDevSessions.data.some((d: any) => d.device_id === 'DEV-TEST-001')).toBe(true);

        const supClearBilling = await rpcCall(baseUrl, nasAuthJwt, 'erp_clear_database_section', {
            p_session_token: supToken, p_section: 'billing', p_password: superPass,
        });
        expect(supClearBilling.status).toBe(403);
        expect(String(supClearBilling.data?.message || '')).toContain('IMMUTABLE_LEDGER_POLICY');

        // Rollout throttle test: 5 failed logins lock user out
        for (let i = 0; i < 5; i++) {
            await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
                p_login: 'm008_admin', p_password: 'wrong-password', p_client_ip: '10.9.9.9',
            });
        }
        const lockedAttempt = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_admin', p_password: adminPass, p_client_ip: '10.9.9.9',
        });
        expect(lockedAttempt.status).toBe(403);
        expect(String(lockedAttempt.data?.error_code || '')).toBe('AUTH_RATE_LIMITED');
        expect(String(lockedAttempt.data?.message || '')).toMatch(/Too many failed login attempts/i);

        // Logout revokes superadmin session token
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_revoke_operator_session', { p_session_token: supToken })).data).toBe(true);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_get_device_sessions', { p_session_token: supToken })).status).toBe(403);

        // Audit log contains server-enforced actor trail
        const auditCnt = Number(dockerExecPsql(`
            SELECT COUNT(*) FROM public.system_audit_log
            WHERE performed_by IN ('m008_admin', 'm008_super', 'm008_operator')
              AND action IN ('OPERATOR_LOGIN', 'CREATE_USER', 'DELETE_USER', 'CREATE_GROUP', 'DELETE_GROUP', 'DELETE_CUSTOMER', 'KICK_SESSION');
        `));
        expect(auditCnt).toBeGreaterThanOrEqual(7);
    }, 60000);

    it('4. Section 5 Controlled Workstation JWT Minting & Pilot Electron DPAPI Provisioning Work End-to-End (Operator Session Tokens Rejected as Bearer)', async () => {
        // Guardrail checks on workstation JWT minter
        const minterCli = path.join(PROJECT_ROOT, 'scripts', 'mint-workstation-nas-jwt.cjs');
        const cliRefusesArgvSecret = spawnSync('node', [minterCli, '--secret', jwtSecret, '--workstation-id', 'ws-pilot-01'], {
            encoding: 'utf8', windowsHide: true,
        });
        expect(cliRefusesArgvSecret.status).not.toBe(0);
        expect(cliRefusesArgvSecret.stderr).toMatch(/Refusing --secret/i);

        expect(() => mintWorkstationNasJwt({
            secretInput: jwtSecret,
            workstationId: 'ws-pilot-01',
            ttlDays: 30,
            compatVerified: false,
        })).toThrow(/compatibility/i);
        expect(() => mintWorkstationNasJwt({
            secretInput: jwtSecret,
            workstationId: 'ws-pilot-01',
            ttlDays: 365,
            compatVerified: true,
        })).toThrow(/between 1 and 90/i);

        // Mint real pilot JWT via stdin into sealed file and confirm raw JWT/secret NEVER printed to stdout/stderr
        const pilotTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-pilot-sec5-'));
        try {
            const sealedFile = path.join(pilotTmp, 'ws-pilot-01.sealed.json');
            const mintOut = execFileSync(
                'node',
                [
                    minterCli,
                    '--secret-stdin',
                    '--workstation-id', 'ws-pilot-01',
                    '--ttl-days', '30',
                    '--compat-verified',
                    '--out-sealed-file', sealedFile,
                ],
                { input: `${jwtSecret}\n`, encoding: 'utf8', windowsHide: true }
            );
            const mintJson = JSON.parse(mintOut.trim());
            expect(mintJson.ok).toBe(true);
            expect(mintJson.metadata.role).toBe('nas_authenticated');
            expect(mintJson.metadata.sub).toBe('ws-pilot-01');
            expect(mintJson.metadata.jti).toMatch(/^[0-9a-f-]{36}$/);

            const sealedEnvelope = JSON.parse(fs.readFileSync(sealedFile, 'utf8'));
            const pilotJwt = String(sealedEnvelope.nasJwtToken);
            expect(mintOut).not.toContain(pilotJwt);
            expect(mintOut).not.toContain(jwtSecret);

            // Prove Migration 008 opaque 64-hex operator token is NOT interchangeable with PostgREST Bearer HS256 JWT
            // Note: m008_admin was rate-limited in Test 3, so sign in cleanly as m008_super on this pilot workstation
            const loginRes = await rpcCall(baseUrl, pilotJwt, 'erp_authenticate_operator', {
                p_login: 'm008_super', p_password: superPass, p_device_id: 'WS-PILOT-01', p_device_type: 'PC',
            });
            expect(loginRes.status).toBe(200);
            const opaqueOpToken = String(loginRes.data.session_token);
            expect(isOpaqueOperatorSessionToken(opaqueOpToken)).toBe(true);
            expect(() => assertValidPostgrestJwtNotOperatorToken(opaqueOpToken)).toThrow(/NOT interchangeable/i);

            const opAsBearerRes = await fetch(`${baseUrl}/make_products?select=id&limit=1`, {
                headers: { Authorization: `Bearer ${opaqueOpToken}` },
            });
            expect(opAsBearerRes.status).toBe(401);

            // Bundle electron/supabase.ts & execute isolated non-Roaming pilot Electron binary persisting via real OS DPAPI v10
            const electronBin = path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
            if (fs.existsSync(electronBin)) {
                const bundlePath = path.join(pilotTmp, 'supabase.pilot.cjs');
                const esbuildBin = require.resolve('esbuild/bin/esbuild', { paths: [PROJECT_ROOT] });
                execFileSync(process.execPath, [
                    esbuildBin,
                    path.join(PROJECT_ROOT, 'electron', 'supabase.ts'),
                    '--bundle', '--platform=node', '--target=node18',
                    '--external:electron', '--external:better-sqlite3', '--external:mysql2',
                    '--external:bcryptjs', '--external:electron-updater', '--external:sharp',
                    `--outfile=${bundlePath}`,
                ], { cwd: PROJECT_ROOT, stdio: 'pipe', windowsHide: true });

                const pilotHarness = path.join(pilotTmp, 'pilot-electron-check.cjs');
                const pilotUserData = path.join(pilotTmp, 'pilotUserData');
                const pilotResultFile = path.join(pilotTmp, 'pilot-result.json');
                fs.mkdirSync(pilotUserData, { recursive: true });
                fs.writeFileSync(pilotHarness, `
                    const assert = require('node:assert/strict');
                    const fs = require('node:fs');
                    const path = require('node:path');
                    const { app, safeStorage } = require('electron');
                    const mode = process.env.LE_PILOT_MODE;
                    process.env.LE_SOFT_ENVIRONMENT = 'testing';
                    process.env.APPDATA = process.env.LE_PILOT_APPDATA;
                    app.setPath('userData', process.env.LE_PILOT_USERDATA);
                    app.whenReady().then(async () => {
                        let supa;
                        try {
                            assert.equal(safeStorage.isEncryptionAvailable(), true);
                            supa = require(process.env.LE_PILOT_BUNDLE);
                            await supa.dbReadyPromise;
                            if (mode === 'provision') {
                                const envJson = JSON.parse(fs.readFileSync(process.env.LE_PILOT_SEALED, 'utf8'));
                                supa.saveSupabaseConfig({
                                    url: process.env.LE_PILOT_PGRST,
                                    anonKey: 'fixture-supabase-anon-key',
                                    nasUrl: process.env.LE_PILOT_PGRST,
                                    nasLocalUrl: process.env.LE_PILOT_PGRST,
                                    nasAnonKey: 'fixture-nas-anon-key',
                                    nasJwtToken: envJson.nasJwtToken,
                                });
                                const disk = JSON.parse(fs.readFileSync(path.join(process.env.LE_PILOT_USERDATA, 'supabase-config.json'), 'utf8'));
                                assert.equal(disk.nasJwtToken.startsWith('enc:v1:safeStorage:'), true);
                                fs.writeFileSync(process.env.LE_PILOT_OUT, JSON.stringify({ provisioned: true }), 'utf8');
                            } else {
                                const diag = supa.getNasJwtDiagnostics();
                                assert.equal(diag.status, 'valid');
                                const recovered = await supa.failoverEngine.verifyAndRecoverNas();
                                assert.equal(recovered, true);
                                fs.writeFileSync(process.env.LE_PILOT_OUT, JSON.stringify({ verified: true, diag }), 'utf8');
                            }
                        } catch (e) {
                            fs.writeFileSync(process.env.LE_PILOT_OUT, JSON.stringify({ error: e.message }), 'utf8');
                            process.exitCode = 1;
                        } finally {
                            supa?.failoverEngine?.stopBackgroundMonitoring?.();
                            if (mode === 'provision') app.quit();
                            else app.exit(process.exitCode || 0);
                        }
                    });
                `, 'utf8');

                const runElectronMode = async (modeName: string) => {
                    return await new Promise<{ code: number; logs: string }>((resolve, reject) => {
                        const cleanEnv = {
                            ...process.env,
                            LE_PILOT_MODE: modeName,
                            LE_PILOT_APPDATA: pilotTmp,
                            LE_PILOT_USERDATA: pilotUserData,
                            LE_PILOT_BUNDLE: bundlePath,
                            LE_PILOT_SEALED: sealedFile,
                            LE_PILOT_PGRST: baseUrl,
                            LE_PILOT_OUT: pilotResultFile,
                        };
                        delete cleanEnv.ELECTRON_RUN_AS_NODE;
                        const child = spawn(electronBin, [pilotHarness], {
                            cwd: PROJECT_ROOT, env: cleanEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
                        });
                        let logs = '';
                        child.stdout.on('data', (d) => { logs += d.toString(); });
                        child.stderr.on('data', (d) => { logs += d.toString(); });
                        child.on('error', reject);
                        child.on('exit', (code) => resolve({ code: code ?? 1, logs }));
                    });
                };

                const provRun = await runElectronMode('provision');
                expect(provRun.code).toBe(0);
                expect(provRun.logs).not.toContain(pilotJwt);
                expect(provRun.logs).not.toContain(jwtSecret);

                const coldRun = await runElectronMode('verify');
                expect(coldRun.code).toBe(0);
                expect(coldRun.logs).not.toContain(pilotJwt);
                expect(coldRun.logs).not.toContain(jwtSecret);
                const pilotRes = JSON.parse(fs.readFileSync(pilotResultFile, 'utf8'));
                expect(pilotRes.verified).toBe(true);
                expect(pilotRes.diag.role).toBe('nas_authenticated');
            }

            // Rollback verification: switch back to pre-cutover URI succeeds cleanly
            execFileSync('docker', ['rm', '-f', pgrstCutoverContainer], { stdio: 'ignore', windowsHide: true });
            execFileSync('docker', [
                'run', '-d',
                '--name', pgrstContainer,
                '--network', netName,
                '-p', `127.0.0.1:${pgrstPort}:3000`,
                '-e', 'PGRST_DB_URI=postgres://admin:pg_test_admin_pw@pg:5432/lesoft',
                '-e', 'PGRST_DB_SCHEMA=public',
                '-e', 'PGRST_DB_ANON_ROLE=web_anon',
                '-e', `PGRST_JWT_SECRET=${jwtSecret}`,
                'postgrest/postgrest:v12.2.0',
            ], { stdio: 'ignore', windowsHide: true });
            await waitForPostgrest(baseUrl, nasAuthJwt);
        } finally {
            fs.rmSync(pilotTmp, { recursive: true, force: true });
        }
    }, 60000);

    it('5. Section 4 Adversarial Verification Across All 14 Migration 008 RPCs (Non-DoS Throttle, Oracle Lockout, Escalation Guards, Session Revocation, Customer Ledger Integrity, Concurrency)', async () => {
        const opPassA = 'OperatorA#12345';
        const opPassB = 'OperatorB#12345';

        // Re-ensure m008_super, m008_admin, m008_operator active cleanly after Test 3 & create m008_op_b
        const hashA = await bcrypt.hash(opPassA, 10);
        const hashB = await bcrypt.hash(opPassB, 10);
        const idsRaw = dockerExecPsql(`
            DELETE FROM le_portal_private.auth_throttle;
            UPDATE public.users SET is_active = 1, force_logout = false WHERE username IN ('m008_super', 'm008_admin');
            INSERT INTO public.users (username, password_hash, full_name, role, email, is_active)
            VALUES
              ('m008_op_a', '${hashA}', 'Op A', 'operator', 'opa@lesoft.local', 1),
              ('m008_op_b', '${hashB}', 'Op B', 'operator', 'opb@lesoft.local', 1)
            ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, is_active = 1, force_logout = false;
            INSERT INTO public.user_groups (name, description, permissions, is_active)
            VALUES ('Super Admin', 'Built-in Super', '{"all":true}'::jsonb, true)
            ON CONFLICT (name) DO NOTHING;
            SELECT (SELECT id FROM public.users WHERE username='m008_op_a') || '|' ||
                   (SELECT id FROM public.users WHERE username='m008_op_b') || '|' ||
                   (SELECT id FROM public.users WHERE username='m008_admin') || '|' ||
                   (SELECT id FROM public.user_groups WHERE lower(name)='super admin' LIMIT 1);
        `);
        const [opAId, opBId, admId, superGrpId] = idsRaw.split('|').map(Number);

        // 1) Company-wide desktop login non-DoS: 5 failed attempts without p_client_ip lock m008_op_a ONLY, not m008_op_b
        for (let i = 0; i < 5; i++) {
            const bad = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
                p_login: 'm008_op_a', p_password: 'wrong-password', p_device_id: 'WS-ADV-1',
            });
            expect(bad.status).toBe(403);
        }
        const opALocked = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_op_a', p_password: opPassA, p_device_id: 'WS-ADV-1',
        });
        expect(opALocked.status).toBe(403);
        expect(opALocked.data?.error_code).toBe('AUTH_RATE_LIMITED');

        const opBLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_op_b', p_password: opPassB, p_device_id: 'WS-ADV-2',
        });
        expect(opBLogin.status).toBe(200);
        const opBToken = String(opBLogin.data.session_token);

        const supLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_super', p_password: superPass, p_device_id: 'WS-SUP',
        });
        expect(supLogin.status).toBe(200);
        const supToken = String(supLogin.data.session_token);

        const admLogin = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_admin', p_password: adminPass, p_device_id: 'WS-ADM',
        });
        expect(admLogin.status).toBe(200);
        const admToken = String(admLogin.data.session_token);

        // 2) Session invalidation on password change (self-change preserves caller tok1, revokes stale tok2)
        const opBLogin2 = await rpcCall(baseUrl, nasAuthJwt, 'erp_authenticate_operator', {
            p_login: 'm008_op_b', p_password: opPassB, p_device_id: 'WS-ADV-2B',
        });
        const opBToken2 = String(opBLogin2.data.session_token);
        const pwChanged = await rpcCall(baseUrl, nasAuthJwt, 'erp_change_user_password', {
            p_session_token: opBToken, p_target_user_id: opBId, p_current_password: opPassB, p_new_password: 'OperatorB#New999',
        });
        expect(pwChanged.status).toBe(200);
        // Stale session tok2 rejected immediately; active tok1 still works
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opBToken2, p_user_id: opBId, p_full_name: 'Should Fail',
        })).status).toBe(403);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opBToken, p_user_id: opBId, p_full_name: 'Self Updated OK',
        })).status).toBe(200);

        // 3) Password oracle throttling on erp_verify_admin_password, erp_change_user_password, erp_clear_database_section
        for (let i = 0; i < 5; i++) {
            const vRes = await rpcCall(baseUrl, nasAuthJwt, 'erp_verify_admin_password', {
                p_session_token: admToken, p_password: `wrong-${i}`,
            });
            expect(vRes.status).toBe(200);
            expect(vRes.data).toBe(false);
        }
        const verifyLocked = await rpcCall(baseUrl, nasAuthJwt, 'erp_verify_admin_password', {
            p_session_token: admToken, p_password: adminPass,
        });
        expect(verifyLocked.status).toBe(403);
        expect(String(verifyLocked.data?.message || '')).toMatch(/AUTH_RATE_LIMITED/i);

        for (let i = 0; i < 5; i++) {
            const cpBad = await rpcCall(baseUrl, nasAuthJwt, 'erp_change_user_password', {
                p_session_token: opBToken, p_target_user_id: opBId, p_current_password: 'bad-current', p_new_password: 'Another#Password',
            });
            expect(cpBad.status).toBe(403);
            expect(cpBad.data?.error_code).toBe('INVALID_PASSWORD');
        }
        const cpLocked = await rpcCall(baseUrl, nasAuthJwt, 'erp_change_user_password', {
            p_session_token: opBToken, p_target_user_id: opBId, p_current_password: 'OperatorB#New999', p_new_password: 'Another#Password',
        });
        expect(cpLocked.status).toBe(403);
        expect(cpLocked.data?.error_code).toBe('AUTH_RATE_LIMITED');

        for (let i = 0; i < 5; i++) {
            const clrBad = await rpcCall(baseUrl, nasAuthJwt, 'erp_clear_database_section', {
                p_session_token: supToken, p_section: 'notifications', p_password: 'bad-password',
            });
            expect(clrBad.status).toBe(403);
            expect(clrBad.data?.error_code).toBe('INVALID_PASSWORD');
        }
        const clrLocked = await rpcCall(baseUrl, nasAuthJwt, 'erp_clear_database_section', {
            p_session_token: supToken, p_section: 'notifications', p_password: superPass,
        });
        expect(clrLocked.status).toBe(403);
        expect(clrLocked.data?.error_code).toBe('AUTH_RATE_LIMITED');

        // 4) Super Admin group escalation & non-admin privileged edits denied
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user_group', {
            p_session_token: admToken, p_name: 'Super Admin', p_permissions: { all: true },
        })).status).toBe(403);

        const regularGrp = await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user_group', {
            p_session_token: admToken, p_name: 'Temp Adv Group', p_permissions: { can_create_user: true, can_edit_user: true, can_edit_groups: true },
        });
        expect(regularGrp.status).toBe(200);
        const regularGrpId = Number(regularGrp.data.id);

        // Operator assigned user-mgmt permissions still cannot edit admin account or create/assign Super Admin group
        dockerExecPsql(`UPDATE public.users SET group_id = ${regularGrpId} WHERE id = ${opBId};`);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user', {
            p_session_token: opBToken, p_user_id: admId, p_full_name: 'Pwned Admin',
        })).status).toBe(403);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
            p_session_token: admToken, p_username: 'esc_grp_user', p_password: 'Password#123', p_group_id: superGrpId,
        })).status).toBe(403);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_update_user_group', {
            p_session_token: admToken, p_group_id: regularGrpId, p_name: 'Super Admin',
        })).status).toBe(403);
        expect((await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_user_group', {
            p_session_token: supToken, p_group_id: superGrpId,
        })).status).toBe(403);

        // 5) Accounting ledger integrity: erp_delete_billing_customer blocks deleting customer with posted bills or payments
        const custWithBillId = Number(dockerExecPsql(`
            WITH c AS (
                INSERT INTO public.billing_customers (name, phone) VALUES ('Billed Customer', '+8801700008888') RETURNING id
            ), b AS (
                INSERT INTO public.bills (invoice_number, customer_id, subtotal, grand_total, platform)
                SELECT 'INV-ADV-001', id, 5000, 5000, 'desktop' FROM c
            )
            SELECT id FROM c;
        `));
        const delBilledCust = await rpcCall(baseUrl, nasAuthJwt, 'erp_delete_billing_customer', {
            p_session_token: supToken, p_customer_id: custWithBillId,
        });
        expect(delBilledCust.status).toBe(409);
        expect(String(delBilledCust.data?.message || '')).toContain('CUSTOMER_HAS_BILLS');

        // 6) Parallel create_user race handling: 1 succeeds, duplicates return 409 cleanly
        const raceRes = await Promise.all(Array.from({ length: 4 }, () =>
            rpcCall(baseUrl, nasAuthJwt, 'erp_create_user', {
                p_session_token: admToken, p_username: `race_user_${runId}`, p_password: 'Race#Password1',
            })
        ));
        expect(raceRes.filter((r) => r.status === 200).length).toBe(1);
        expect(raceRes.filter((r) => r.status === 409).length).toBe(3);

        // 7) Fail-closed invalid session checks across all 12 session-authenticated 008 RPCs
        const badTok = '0'.repeat(64);
        for (const [fn, args] of [
            ['erp_verify_admin_password', { p_session_token: badTok, p_password: 'x' }],
            ['erp_change_user_password', { p_session_token: badTok, p_target_user_id: opBId, p_current_password: 'x', p_new_password: 'yyyy' }],
            ['erp_create_user', { p_session_token: badTok, p_username: 'x', p_password: 'yyyy' }],
            ['erp_update_user', { p_session_token: badTok, p_user_id: opBId, p_full_name: 'x' }],
            ['erp_delete_user', { p_session_token: badTok, p_target_user_id: opAId }],
            ['erp_create_user_group', { p_session_token: badTok, p_name: 'x' }],
            ['erp_update_user_group', { p_session_token: badTok, p_group_id: regularGrpId }],
            ['erp_delete_user_group', { p_session_token: badTok, p_group_id: regularGrpId }],
            ['erp_delete_billing_customer', { p_session_token: badTok, p_customer_id: custWithBillId }],
            ['erp_kick_user_session', { p_session_token: badTok, p_target_user_id: opAId }],
            ['erp_get_device_sessions', { p_session_token: badTok }],
            ['erp_clear_database_section', { p_session_token: badTok, p_section: 'notifications', p_password: 'x' }],
        ] as Array<[string, Record<string, any>]>) {
            const unauth = await rpcCall(baseUrl, nasAuthJwt, fn, args);
            expect(unauth.status, `${fn} should fail closed on invalid session`).toBe(403);
        }
    }, 60000);
});
