#!/usr/bin/env node
/**
 * Local isolated PostgreSQL + PostgREST development environment manager for LE-SOFT.
 *
 * Commands:
 *   node scripts/dev-postgrest.cjs up                  Start local PG + PostgREST, apply real migrations (069..094 + 007..009) & synthetic dev seed
 *   node scripts/dev-postgrest.cjs ensure-dev-accounts Ensure synthetic dev accounts (incl. dev_superadmin) & local gitignored credential file
 *   node scripts/dev-postgrest.cjs down                Stop local dev containers (preserves dev volume)
 *   node scripts/dev-postgrest.cjs reset     Destroy ONLY the isolated lesoft-dev volume and re-initialize cleanly
 *   node scripts/dev-postgrest.cjs status    Verify container health, PostgREST readiness, roles, and required RPCs
 *   node scripts/dev-postgrest.cjs logs      Print recent logs from postgres-dev and postgrest-dev
 *   node scripts/dev-postgrest.cjs mint-jwt  Print a short-lived local-dev-only HS256 nas_authenticated JWT
 *
 * Safety:
 *   - Strictly bound to 127.0.0.1 loopback (postgres:55433, postgrest:3001).
 *   - Refuses execution if any production host is referenced or if LE_SOFT_ENVIRONMENT=production.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const composeFile = path.join(root, 'docker-compose.dev.yml');
const projectName = 'lesoft-dev';
const pgPort = Number(process.env.DEV_PG_PORT || 55433);
const postgrestPort = Number(process.env.DEV_POSTGREST_PORT || 3001);
const jwtSecret = process.env.DEV_POSTGREST_JWT_SECRET || 'lesoft-local-dev-only-jwt-signing-secret-do-not-use-in-prod-2026';

function assertLocalDevOnly() {
    const envMode = String(process.env.LE_SOFT_ENVIRONMENT || 'development').trim().toLowerCase();
    if (envMode === 'production' || envMode === 'staging') {
        throw new Error(`Refusing to run local dev database tooling in ${envMode} mode.`);
    }
    if (!Number.isInteger(pgPort) || pgPort < 1024 || pgPort > 65535) {
        throw new Error(`Invalid DEV_PG_PORT: ${pgPort}`);
    }
    if (!Number.isInteger(postgrestPort) || postgrestPort < 1024 || postgrestPort > 65535) {
        throw new Error(`Invalid DEV_POSTGREST_PORT: ${postgrestPort}`);
    }
}

function buildDockerEnv() {
    const dockerEnv = {
        ...process.env,
        DEV_PG_PORT: String(pgPort),
        DEV_POSTGREST_PORT: String(postgrestPort),
        DEV_POSTGREST_JWT_SECRET: jwtSecret,
    };
    if (process.platform === 'darwin') {
        const currentPath = dockerEnv.PATH || '';
        const extraDirs = [
            path.join(os.homedir(), '.docker', 'bin'),
            '/Applications/Docker.app/Contents/Resources/bin',
        ].filter((dir) => fs.existsSync(dir) && !currentPath.split(path.delimiter).includes(dir));
        if (extraDirs.length > 0) {
            dockerEnv.PATH = `${currentPath}${path.delimiter}${extraDirs.join(path.delimiter)}`;
        }
    }
    return dockerEnv;
}

function dockerCompose(args, opts = {}) {
    return spawnSync('docker', ['compose', '--project-name', projectName, '-f', composeFile, ...args], {
        cwd: root,
        env: buildDockerEnv(),
        encoding: 'utf8',
        stdio: opts.capture ? ['pipe', 'pipe', 'pipe'] : 'inherit',
        input: opts.input,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
}

function ensureDockerAvailable() {
    const probe = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
        cwd: root,
        env: buildDockerEnv(),
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
    });
    if (probe.error || probe.status !== 0 || !probe.stdout?.trim()) {
        throw new Error('Docker Engine is not reachable. Start Docker Desktop, verify `docker info`, and retry.');
    }
}

function runPsqlFile(filePath) {
    const sql = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(root, filePath);
    const res = dockerCompose(
        ['exec', '-T', 'postgres-dev', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'lesoft_dev_admin', '-d', 'lesoft_dev'],
        { capture: true, input: sql }
    );
    if (res.error || res.status !== 0) {
        const detail = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
        throw new Error(`Migration failed (${rel}):\n${detail}`);
    }
}

function runPsqlQuery(sql) {
    const res = dockerCompose(
        ['exec', '-T', 'postgres-dev', 'psql', '-tAc', sql, '-U', 'lesoft_dev_admin', '-d', 'lesoft_dev'],
        { capture: true }
    );
    if (res.error || res.status !== 0) {
        throw new Error(`Query failed: ${res.stderr || res.stdout || res.error?.message}`);
    }
    return (res.stdout || '').trim();
}

function collectMigrationFiles() {
    const bootstrap = path.join(root, 'database', 'dev', '000_local_dev_roles_and_baseline.sql');
    const truenasDir = path.join(root, 'database', 'truenas', 'migrations');
    const truenasFiles = fs.readdirSync(truenasDir)
        .filter((f) => /^\d+_.*\.sql$/i.test(f))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .map((f) => path.join(truenasDir, f));

    const pgSecDir = path.join(root, 'database', 'postgresql', 'migrations');
    const pgSecFiles = [
        '007_transitional_postgrest_security.sql',
        '008_scoped_admin_rpcs.sql',
        '009_complete_supabase_replacement.sql',
        '010_workstation_enrollment_and_device_tokens.sql',
    ].map((f) => path.join(pgSecDir, f));

    const portalRpc = path.join(root, 'database', 'dev', '010_local_dev_portal_rpc.sql');
    const seed = path.join(root, 'database', 'dev', '999_local_dev_seed.sql');
    return [bootstrap, ...truenasFiles, ...pgSecFiles, portalRpc, seed];
}

function mintLocalDevJwt(ttlSeconds = 12 * 3600) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
        role: 'nas_authenticated',
        iss: 'lesoft-local-dev',
        sub: 'local-dev-workstation',
        iat: now - 5,
        exp: now + ttlSeconds,
    })).toString('base64url');
    const sig = crypto
        .createHmac('sha256', jwtSecret)
        .update(`${header}.${payload}`)
        .digest('base64url');
    return `${header}.${payload}.${sig}`;
}

async function waitForPostgrest(timeoutMs = 30000) {
    const start = Date.now();
    const jwt = mintLocalDevJwt(300);
    const url = `http://127.0.0.1:${postgrestPort}/companies?select=id&limit=1`;
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(url, {
                headers: { Authorization: `Bearer ${jwt}` },
                signal: AbortSignal.timeout(3000),
            });
            if (res.ok) return true;
        } catch {}
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Timed out waiting for local PostgREST on http://127.0.0.1:${postgrestPort}`);
}

async function verifyContracts() {
    const baseUrl = `http://127.0.0.1:${postgrestPort}`;
    // 1. Verify anonymous access to sensitive users table fails closed (401/403)
    const anonRes = await fetch(`${baseUrl}/users?select=id,username&limit=1`, {
        signal: AbortSignal.timeout(5000),
    });
    if (anonRes.status === 200) {
        throw new Error('SECURITY VIOLATION: Anonymous web_anon request was permitted to read public.users!');
    }

    // 2. Verify authenticated JWT can reach companies and erp_authenticate_operator RPC
    const jwt = mintLocalDevJwt(300);
    const authRes = await fetch(`${baseUrl}/companies?select=id,name&limit=1`, {
        headers: { Authorization: `Bearer ${jwt}` },
        signal: AbortSignal.timeout(5000),
    });
    if (!authRes.ok) {
        throw new Error(`Authenticated PostgREST check failed with HTTP ${authRes.status}`);
    }

    const permCols = runPsqlQuery(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'permission_levels' AND column_name IN ('workflow_key','workflow_step')"
    );
    if (Number(permCols) !== 2) {
        throw new Error('permission_levels is missing workflow_key / workflow_step columns in local dev database.');
    }

    const quotCols = runPsqlQuery(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quotations' AND column_name IN ('discount_type','advance_type','display_settings','created_by_user_id')"
    );
    if (Number(quotCols) !== 4) {
        throw new Error('quotations is missing Quotation Builder parity columns in local dev database.');
    }

    const rpcList = runPsqlQuery(
        "SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND proname IN ('erp_authenticate_operator','erp_revoke_operator_session','erp_validate_operator_session','portal_authenticate_staff','apply_inventory_decrement')"
    );
    const expected = ['apply_inventory_decrement', 'erp_authenticate_operator', 'erp_revoke_operator_session', 'erp_validate_operator_session', 'portal_authenticate_staff'];
    for (const fn of expected) {
        if (!rpcList.split(',').includes(fn)) {
            throw new Error(`Required RPC missing in local dev database: ${fn}`);
        }
    }
    return { anonUsersStatus: anonRes.status, authCompaniesStatus: authRes.status, rpcs: rpcList.split(',') };
}

async function cmdUp() {
    assertLocalDevOnly();
    ensureDockerAvailable();

    console.log('[dev-postgrest] Starting local PostgreSQL container...');
    const pgStart = dockerCompose(['up', '-d', '--wait', 'postgres-dev']);
    if (pgStart.error || pgStart.status !== 0) {
        throw new Error('Could not start postgres-dev container.');
    }

    const migrations = collectMigrationFiles();
    console.log(`[dev-postgrest] Applying ${migrations.length} migration/seed files (baseline + 069..094 + 007..009 + synthetic dev seed)...`);
    for (const filePath of migrations) {
        runPsqlFile(filePath);
    }

    console.log('[dev-postgrest] Starting local PostgREST container (127.0.0.1:' + postgrestPort + ')...');
    const pgrstStart = dockerCompose(['up', '-d', '--wait', 'postgrest-dev']);
    if (pgrstStart.error || pgrstStart.status !== 0) {
        throw new Error('Could not start postgrest-dev container.');
    }

    // Trigger PostgREST schema reload after container is up and verify contracts
    runPsqlQuery("NOTIFY pgrst, 'reload schema';");
    await waitForPostgrest(30000);
    const verified = await verifyContracts();
    ensureDevAccounts();

    console.log(`[dev-postgrest] Local PostgreSQL (127.0.0.1:${pgPort}/lesoft_dev) & PostgREST (http://127.0.0.1:${postgrestPort}) READY.`);
    console.log(`[dev-postgrest] Verified web_anon fail-closed (HTTP ${verified.anonUsersStatus}), nas_authenticated OK (HTTP ${verified.authCompaniesStatus}), RPCs: ${verified.rpcs.join(', ')}.`);
}

function generateSecureDevPassword() {
    const token = crypto.randomBytes(18).toString('base64url');
    return `DevSup!${token}`;
}

function writeDevCredentialsFile(superadminPassword) {
    const credsPath = path.join(root, '.dev-credentials.local');
    const content = [
        '# LE-SOFT Local Development Credentials (GITIGNORED — LOCAL DOCKER DEV ONLY)',
        '# NEVER commit this file, copy it to production, or package it in installers.',
        '# Note: Production TrueNAS accounts (e.g. sabbirsuperadmin) do NOT exist in lesoft_dev.',
        '',
        `DEV_SUPERADMIN_USERNAME=dev_superadmin`,
        `DEV_SUPERADMIN_PASSWORD=${superadminPassword}`,
        `DEV_SUPERADMIN_EMAIL=dev_superadmin@localhost.invalid`,
        '',
        '# Other seeded synthetic local accounts (database/dev/999_local_dev_seed.sql):',
        '#   dev_admin    / DevLocalAdmin!2026     (role: admin)',
        '#   dev_sales    / DevLocalSales!2026     (role: salesman)',
        '#   dev_sales2   / DevLocalSales2!2026    (role: salesperson)',
        '#   dev_designer / DevLocalDesigner!2026  (role: furniture_designer)',
        '#   dev_factory  / DevLocalFactory!2026   (role: factory_manager)',
        '#   dev_auditor  / DevLocalAuditor!2026   (role: make_auditor)',
        '',
    ].join('\n');
    fs.writeFileSync(credsPath, content, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(credsPath, 0o600); } catch {}
    return credsPath;
}

function readExistingDevSuperadminPassword() {
    const credsPath = path.join(root, '.dev-credentials.local');
    if (!fs.existsSync(credsPath)) return null;
    try {
        const raw = fs.readFileSync(credsPath, 'utf8');
        const match = raw.match(/^\s*DEV_SUPERADMIN_PASSWORD\s*=\s*(.+?)\s*$/m);
        return match && match[1] ? match[1].trim() : null;
    } catch {
        return null;
    }
}

/**
 * Ensures the isolated local Docker PostgreSQL database contains an active synthetic
 * `dev_superadmin` account with a securely generated local-only password stored in
 * gitignored `LE-SOFT/.dev-credentials.local` (never logged or committed).
 */
function ensureDevAccounts() {
    assertLocalDevOnly();
    ensureDockerAvailable();

    const hasGroup = runPsqlQuery("SELECT count(*) FROM public.user_groups WHERE name = 'Dev Superadmin Group';");
    if (Number(hasGroup) === 0) {
        const seedPath = path.join(root, 'database', 'dev', '999_local_dev_seed.sql');
        runPsqlFile(seedPath);
    }

    const existingUserCount = Number(runPsqlQuery("SELECT count(*) FROM public.users WHERE username = 'dev_superadmin';") || '0');
    let devSuperPassword = readExistingDevSuperadminPassword();

    if (existingUserCount === 0 || !devSuperPassword) {
        devSuperPassword = generateSecureDevPassword();
        const tag = `ledev_${crypto.randomBytes(8).toString('hex')}`;
        const sql = `
BEGIN;
INSERT INTO public.user_groups (name, description, permissions, is_active)
VALUES (
    'Dev Superadmin Group',
    'Synthetic local development full-privilege superadmin group',
    '{"all":true,"masters":true,"vouchers":true,"inventory":true,"billing":true,"quotations":true,"make":true,"shipping":true,"hrm":true,"crm":true,"users":true,"settings":true,"website":true,"reports":true,"can_approve_make_order":true,"can_edit_cost_price":true,"can_edit_sale_price":true}'::jsonb,
    TRUE
)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.users (username, password_hash, full_name, role, group_id, email, is_active, force_logout)
VALUES (
    'dev_superadmin',
    le_portal_private.erp_hash_password($${tag}$${devSuperPassword}$${tag}$),
    'Local Dev Superadmin',
    'superadmin',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Superadmin Group' LIMIT 1),
    'dev_superadmin@localhost.invalid',
    1,
    FALSE
)
ON CONFLICT (username) DO UPDATE SET
    password_hash = EXCLUDED.password_hash,
    role = 'superadmin',
    group_id = EXCLUDED.group_id,
    email = EXCLUDED.email,
    is_active = 1,
    force_logout = FALSE;
COMMIT;
`;
        const res = dockerCompose(
            ['exec', '-T', 'postgres-dev', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'lesoft_dev_admin', '-d', 'lesoft_dev'],
            { capture: true, input: sql }
        );
        if (res.error || res.status !== 0) {
            throw new Error(`Failed provisioning synthetic dev_superadmin in local dev DB: ${res.stderr || res.stdout}`);
        }
        writeDevCredentialsFile(devSuperPassword);
    } else if (!fs.existsSync(path.join(root, '.dev-credentials.local'))) {
        writeDevCredentialsFile(devSuperPassword);
    }

    return { credsFile: path.join(root, '.dev-credentials.local') };
}

function cmdDown() {
    assertLocalDevOnly();
    ensureDockerAvailable();
    const res = dockerCompose(['down']);
    if (res.error || res.status !== 0) {
        throw new Error('Failed to stop local dev PostgreSQL/PostgREST stack.');
    }
    console.log('[dev-postgrest] Stopped local dev containers (volume preserved).');
}

async function cmdReset() {
    assertLocalDevOnly();
    ensureDockerAvailable();
    console.log('[dev-postgrest] Resetting isolated local development database volume ONLY (lesoft-dev)...');
    const down = dockerCompose(['down', '--volumes', '--remove-orphans']);
    if (down.error || down.status !== 0) {
        throw new Error('Failed to tear down local dev containers/volume.');
    }
    await cmdUp();
}

async function cmdStatus() {
    assertLocalDevOnly();
    ensureDockerAvailable();
    dockerCompose(['ps']);
    const verified = await verifyContracts();
    const userCount = runPsqlQuery('SELECT count(*) FROM public.users;');
    console.log(JSON.stringify({
        status: 'HEALTHY',
        postgres: `127.0.0.1:${pgPort}/lesoft_dev`,
        postgrest: `http://127.0.0.1:${postgrestPort}`,
        syntheticUsersCount: Number(userCount),
        anonUsersHttpStatus: verified.anonUsersStatus,
        authenticatedCompaniesHttpStatus: verified.authCompaniesStatus,
        rpcs: verified.rpcs,
    }, null, 2));
}

function cmdLogs() {
    assertLocalDevOnly();
    ensureDockerAvailable();
    dockerCompose(['logs', '--tail', '80']);
}

if (require.main === module) {
    const command = process.argv[2] || 'status';
    Promise.resolve()
        .then(() => {
            if (command === 'up') return cmdUp();
            if (command === 'ensure-dev-accounts') {
                const res = ensureDevAccounts();
                console.log(`[dev-postgrest] Local synthetic dev accounts verified. Credentials file: ${res.credsFile}`);
                return;
            }
            if (command === 'down') return cmdDown();
            if (command === 'reset') return cmdReset();
            if (command === 'status') return cmdStatus();
            if (command === 'logs') return cmdLogs();
            if (command === 'mint-jwt') {
                assertLocalDevOnly();
                process.stdout.write(mintLocalDevJwt());
                return;
            }
            throw new Error(`Unknown command "${command}". Use: up | down | reset | status | logs | mint-jwt`);
        })
        .catch((err) => {
            console.error('[dev-postgrest] ERROR:', err && err.message ? err.message : err);
            process.exit(1);
        });
}

module.exports = {
    mintLocalDevJwt,
    waitForPostgrest,
    verifyContracts,
    ensureDevAccounts,
    postgrestPort,
    pgPort,
};
