const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const composeFile = path.join(root, 'docker-compose.test.yml');

function buildDockerEnv() {
    const dockerEnv = { ...process.env };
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
const external = process.env.LE_SOFT_TEST_PG_EXTERNAL === 'true';
const projectName = `lesoft-test-${process.pid}`;
const connectionString = external
    ? (process.env.TEST_POSTGRES_URL || 'postgresql://lesoft_test:test-only-password@127.0.0.1:5432/lesoft_test')
    : 'postgresql://lesoft_test:test-only-password@127.0.0.1:55432/lesoft_test';

function validateLocalTestDatabase(value) {
    let parsed;
    try { parsed = new URL(value); } catch { throw new Error('Test database URL is invalid.'); }
    const host = parsed.hostname.toLowerCase();
    const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)
        || !['localhost', '127.0.0.1', '::1'].includes(host)
        || database !== 'lesoft_test') {
        throw new Error('Database integration tests only accept a local PostgreSQL database named lesoft_test.');
    }
}

function compose(args) {
    return spawnSync('docker', ['compose', '--project-name', projectName, '-f', composeFile, ...args], {
        cwd: root,
        env: buildDockerEnv(),
        stdio: 'inherit',
        windowsHide: true,
    });
}

async function ensureClusterRoles(connStr) {
    const baselinePath = path.join(root, 'database', 'dev', '000_local_dev_roles_and_baseline.sql');
    if (!fs.existsSync(baselinePath)) return;
    const rolePreamble = fs.readFileSync(baselinePath, 'utf8').split('-- 2. Core ERP')[0];
    if (!rolePreamble || !rolePreamble.includes('CREATE ROLE')) return;
    const { Client } = require('pg');
    const client = new Client({ connectionString: connStr });
    await client.connect();
    try {
        await client.query(rolePreamble);
    } finally {
        await client.end().catch(() => {});
    }
}

async function main() {
    validateLocalTestDatabase(connectionString);
    let started = false;
    if (!external) {
        const start = compose(['up', '-d', '--wait']);
        if (start.error) throw start.error;
        if (start.status !== 0) throw new Error('Could not start the isolated test PostgreSQL container.');
        started = true;
    }

    try {
        await ensureClusterRoles(connectionString);
    } catch (error) {
        if (started) {
            compose(['down', '-v', '--remove-orphans']);
        }
        throw error;
    }

    const env = { ...process.env, LE_SOFT_TEST_PG: '1' };
    for (const key of [
        'SUPABASE_STAGING_DB_URL', 'DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY', 'NAS_URL', 'NAS_JWT_TOKEN', 'NAS_STORAGE_URL',
        'LOCAL_SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_LOCAL_API_URL', 'LE_RUN_LOCAL_SUPABASE_E2E',
        'RUN_LOCAL_DB_RECONCILIATION',
        'ALLOW_DISPOSABLE_STAGING_TESTS', 'RUN_LIVE_TELEMETRY_TESTS',
        'RUN_LIVE_DB_RECONCILIATION', 'LE_RUN_LIVE_NAS_E2E',
    ]) delete env[key];
    env.LE_SOFT_ENVIRONMENT = 'testing';
    env.NODE_ENV = 'test';
    env.TEST_POSTGRES_URL = connectionString;
    env.ALLOW_DISPOSABLE_STAGING_TESTS = 'true';

const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
    const child = spawn(process.execPath, [
        vitest,
        'run',
        'tests/integration/tombstone-authorization.pg-integration.test.ts',
        'tests/integration/supabase-quota-rpc.pg-integration.test.ts',
        'tests/integration/inventory-decrement-idempotency.pg-integration.test.ts',
        'tests/integration/permission-levels-workflow.pg-integration.test.ts',
        'tests/integration/make-order-cleanup.pg-integration.test.ts',
        'tests/integration/quotation-builder.pg-integration.test.ts',
        'tests/integration/shared-auth-parity.pg-integration.test.ts',
        ...process.argv.slice(2),
    ], { cwd: root, env, stdio: 'inherit', windowsHide: true });
    const code = await new Promise((resolve) => {
        child.on('error', (error) => { console.error('Could not start PostgreSQL tests:', error.message); resolve(1); });
        child.on('close', (exitCode) => resolve(exitCode ?? 1));
    });

    if (started) {
        const stop = compose(['down', '--volumes', '--remove-orphans']);
        if (stop.error || stop.status !== 0) console.error('Warning: the isolated PostgreSQL test container did not shut down cleanly.');
    }
    return code;
}

main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
});
