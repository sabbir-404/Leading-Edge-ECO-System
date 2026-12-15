const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const mode = process.argv[2] || 'development';
if (!['development', 'staging'].includes(mode)) throw new Error('Use development or staging for this local launcher.');

function parseEnvFile(file) {
    if (!fs.existsSync(file)) return {};
    const parsed = {};
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!match || match[1].startsWith('#')) continue;
        parsed[match[1]] = match[2].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, d, s) => d ?? s);
    }
    return parsed;
}

function assertSafeEndpoint(key, value) {
    if (!value) return;
    let url;
    try { url = new URL(value); } catch { throw new Error(`${key} must be a valid URL.`); }
    const host = url.hostname.toLowerCase();
    const productionHosts = new Set([
        'ildkkgjrolcjijwfokek.supabase.co', '100.88.85.6', '192.168.1.14',
        'db.lenas.me', 'storage.lenas.me',
    ]);
    if (productionHosts.has(host)) throw new Error(`${key} points to the production service; the development launcher refuses it.`);
    if (mode === 'development' && !['localhost', '127.0.0.1', '::1'].includes(host)) {
        throw new Error(`${key} must use a loopback endpoint in development.`);
    }
}

const env = { ...process.env };
// Never allow Electron-based IDE shells (VS Code / Antigravity) to force Electron into plain-Node mode.
delete env.ELECTRON_RUN_AS_NODE;
// On macOS non-login shells, Docker Desktop's CLI symlink (~/.docker/bin) may not be in PATH yet.
if (process.platform === 'darwin') {
    const currentPath = env.PATH || '';
    const extraDirs = [
        path.join(os.homedir(), '.docker', 'bin'),
        '/Applications/Docker.app/Contents/Resources/bin',
    ].filter((dir) => fs.existsSync(dir) && !currentPath.split(path.delimiter).includes(dir));
    if (extraDirs.length > 0) {
        env.PATH = `${currentPath}${path.delimiter}${extraDirs.join(path.delimiter)}`;
    }
}
for (const key of [
    'SUPABASE_STAGING_DB_URL', 'TEST_POSTGRES_URL', 'DATABASE_URL', 'SUPABASE_URL',
    'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'NAS_URL', 'NAS_ANON_KEY',
    'NAS_JWT_TOKEN', 'NAS_STORAGE_URL', 'NAS_LOCAL_URL', 'NAS_LOCAL_STORAGE_URL',
    'NAS_TUNNEL_URL', 'NAS_TUNNEL_STORAGE_URL', 'CF_ACCESS_CLIENT_ID',
    'CF_ACCESS_CLIENT_SECRET', 'HOSTINGER_UPLOAD_SECRET', 'LE_TEST_HEARTBEAT_URL',
    'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY',
    'MINIO_ENDPOINT', 'MINIO_PORT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY',
    'NATS_URL', 'SUPABASE_LOCAL_API_URL', 'LOCAL_SUPABASE_SERVICE_ROLE_KEY',
    'LE_LOCAL_SUPABASE_SERVICE_ROLE_KEY',
    'SUPABASE_STAGING_DB_URL', 'TEST_POSTGRES_URL', 'DATABASE_URL', 'LE_SOFT_USER_DATA_DIR',
]) delete env[key];

const localConfig = parseEnvFile(path.join(root, `.env.${mode}.local`));
const allowedKeys = new Set([
    'SUPABASE_URL', 'NAS_URL', 'NAS_STORAGE_URL', 'NAS_LOCAL_URL',
    'NAS_LOCAL_STORAGE_URL', 'NAS_TUNNEL_URL', 'NAS_TUNNEL_STORAGE_URL',
    'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'NAS_ANON_KEY',
    'NAS_JWT_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET',
    'LE_FIELD_ENCRYPTION_KEY',
]);
for (const [key, value] of Object.entries(localConfig)) {
    if (!allowedKeys.has(key)) continue;
    if (['SUPABASE_URL', 'NAS_URL', 'NAS_STORAGE_URL', 'NAS_LOCAL_URL', 'NAS_LOCAL_STORAGE_URL', 'NAS_TUNNEL_URL', 'NAS_TUNNEL_STORAGE_URL'].includes(key)) {
        assertSafeEndpoint(key, value);
    }
    if (mode === 'development' && ['SUPABASE_SERVICE_ROLE_KEY', 'NAS_JWT_TOKEN', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET'].includes(key)) continue;
    env[key] = value;
}

env.LE_SOFT_ENVIRONMENT = mode;
env.NODE_ENV = 'development';
env.SUPABASE_URL ||= 'http://127.0.0.1:54321';
env.SUPABASE_ANON_KEY ||= '';
env.NAS_URL ||= 'http://127.0.0.1:3001';
env.NAS_LOCAL_URL ||= 'http://127.0.0.1:3001';
env.NAS_STORAGE_URL ||= 'http://127.0.0.1:8081';
env.NAS_LOCAL_STORAGE_URL ||= 'http://127.0.0.1:8081';
// Resolve package CLIs from their public package.json export instead of
// reaching through private paths blocked by Node's exports map.
function resolvePackageBin(packageName, commandName) {
    const packageJson = require.resolve(`${packageName}/package.json`);
    const metadata = JSON.parse(fs.readFileSync(packageJson, 'utf8'));
    const executable = metadata.bin?.[commandName];
    if (typeof executable !== 'string') {
        throw new Error(`The installed ${packageName} package does not declare its ${commandName} CLI. Reinstall dependencies and retry.`);
    }
    return path.resolve(path.dirname(packageJson), executable);
}

function readLocalSupabaseStatus(cli, workdir) {
    const status = spawnSync(process.execPath, [cli, 'status', '--output', 'json', '--workdir', workdir], {
        cwd: workdir,
        env,
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
    });
    if (status.status !== 0 || status.error) return null;
    try { return JSON.parse(status.stdout); } catch { return null; }
}

function prepareDevelopmentSupabaseWorkdir() {
    const helper = path.join(root, 'scripts', 'prepare-development-supabase.cjs');
    const prepared = spawnSync(process.execPath, [helper], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
    });
    if (prepared.error || prepared.status !== 0) {
        if (prepared.stderr?.trim()) console.error(prepared.stderr.trim());
        throw new Error('Could not prepare the isolated development database without changing existing local data.');
    }
    const workdir = prepared.stdout.trim();
    if (!workdir || !fs.existsSync(path.join(workdir, 'supabase', 'config.toml'))) {
        throw new Error('The isolated development database directory is incomplete.');
    }
    return workdir;
}

function applyDevelopmentMigrations(cli, workdir) {
    const migrated = spawnSync(process.execPath, [cli, 'migration', 'up', '--local', '--workdir', workdir], {
        cwd: workdir,
        env,
        encoding: 'utf8',
        timeout: 300_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
    });
    if (migrated.error || migrated.status !== 0) {
        const detail = `${migrated.stdout || ''}\n${migrated.stderr || ''}`.trim();
        if (detail) console.error(detail);
        throw new Error('The isolated development schema could not be applied. Existing production and previous development data were not reset.');
    }
}

function isDevelopmentSchemaHealthy(apiUrl, serviceRoleKey) {
    if (!serviceRoleKey) return false;
    const endpoints = [
        '/rest/v1/users?select=id%2Cauth_id%2Cusername%2Cpassword_hash%2Cgroup_id%2Cis_active&limit=0',
        '/rest/v1/user_groups?select=id%2Cname%2Cpermissions&limit=0',
    ];
    const script = `const base=${JSON.stringify(apiUrl)};const key=process.env.LE_LOCAL_SUPABASE_SERVICE_ROLE_KEY;(async()=>{try{await Promise.all(${JSON.stringify(endpoints)}.map((route)=>fetch(new URL(route,base),{headers:{apikey:key,Authorization:'Bearer '+key}}).then((response)=>{if(!response.ok)throw new Error('schema probe failed: '+response.status)})));process.exitCode=0}catch{process.exitCode=1}})()`;
    const probeEnv = { ...env, LE_LOCAL_SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey };
    const probe = spawnSync(process.execPath, ['-e', script], {
        cwd: root,
        env: probeEnv,
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
    });
    return probe.status === 0 && !probe.error;
}

function dockerEngineAvailable() {
    const result = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 8_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
    });
    return result.status === 0 && !result.error && Boolean(result.stdout?.trim());
}

function isLocalSupabaseEndpoint(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'http:'
            && ['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase())
            && url.port === '54321'
            && ['', '/'].includes(url.pathname);
    } catch {
        return false;
    }
}

function isLocalAuthHealthy(apiUrl) {
    const healthUrl = new URL('/auth/v1/health', apiUrl).href;
    const probe = spawnSync(process.execPath, [
        '-e',
        `(async()=>{try{const response=await fetch(${JSON.stringify(healthUrl)}, { signal: AbortSignal.timeout(4000) });process.exitCode=response.ok?0:1}catch{process.exitCode=1}})()`,
    ], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 6_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
    });
    return probe.status === 0 && !probe.error;
}

function findAvailableVitePort(startPort = 5173, endPort = 5199) {
    for (let port = startPort; port <= endPort; port++) {
        const probe = spawnSync(process.execPath, ['-e', [
            "const net=require('node:net');",
            `const server=net.createServer();server.once('error',()=>process.exit(1));server.listen(${port},'127.0.0.1',()=>server.close(()=>process.exit(0)));`,
        ].join('')], {
            cwd: root,
            env,
            encoding: 'utf8',
            timeout: 2_000,
            windowsHide: true,
            maxBuffer: 16 * 1024,
        });
        if (probe.status === 0 && !probe.error) return port;
    }
    throw new Error(`No free Vite development port is available between ${startPort} and ${endPort}.`);
}

const viteOnly = process.argv[3] === '--vite-only';
const devBackend = String(process.env.LE_DEV_BACKEND || 'postgrest').trim().toLowerCase();

if (mode === 'development' && !viteOnly && devBackend !== 'supabase') {
    const devPgScript = path.join(root, 'scripts', 'dev-postgrest.cjs');
    const devPg = require(devPgScript);
    const localPostgrestUrl = `http://127.0.0.1:${devPg.postgrestPort}`;
    env.NAS_URL = localPostgrestUrl;
    env.NAS_LOCAL_URL = localPostgrestUrl;
    env.LE_FIELD_ENCRYPTION_KEY ||= 'dev-only-field-encryption-key-replace-locally';

    let postgrestHealthy = false;
    try {
        const probe = spawnSync(process.execPath, [devPgScript, 'status'], {
            cwd: root,
            env,
            encoding: 'utf8',
            timeout: 15_000,
            windowsHide: true,
        });
        postgrestHealthy = !probe.error && probe.status === 0;
    } catch {
        postgrestHealthy = false;
    }

    if (!postgrestHealthy) {
        if (!dockerEngineAvailable()) {
            console.error('Docker Engine is not reachable. Start Docker Desktop, verify `docker info`, then run `npm run dev:db:up` and `npm run electron:dev`. No production credentials were loaded.');
            process.exit(1);
        }
        console.log('Starting isolated local PostgreSQL + PostgREST development stack (migrations 069..094 + 007..009)...');
        const up = spawnSync(process.execPath, [devPgScript, 'up'], {
            cwd: root,
            env,
            stdio: 'inherit',
            timeout: 300_000,
            windowsHide: true,
        });
        if (up.error || up.status !== 0) {
            console.error('Could not start the isolated local PostgreSQL + PostgREST development stack. No production credentials were loaded.');
            process.exit(1);
        }
    }

    // Mint a short-lived local-only HS256 nas_authenticated JWT in memory for Electron main process.
    // Never written to .env and never exposed through Vite VITE_* variables.
    env.LE_LOCAL_DEV_NAS_JWT = devPg.mintLocalDevJwt(12 * 3600);
    const devAcctResult = devPg.ensureDevAccounts();
    console.log(`Verified isolated local PostgreSQL + PostgREST development backend at ${localPostgrestUrl}.`);
    console.log(`Local dev credentials saved in ${path.relative(root, devAcctResult.credsFile)} (production TrueNAS logins do not work in local dev).`);
} else if (mode === 'development' && devBackend === 'supabase' && isLocalSupabaseEndpoint(env.SUPABASE_URL)) {
    try {
        const cli = resolvePackageBin('supabase', 'supabase');
        const workdir = prepareDevelopmentSupabaseWorkdir();
        let localStatus = readLocalSupabaseStatus(cli, workdir);
        let reportedUrl = typeof localStatus?.API_URL === 'string' ? new URL(localStatus.API_URL) : null;
        let localKey = localStatus?.ANON_KEY || localStatus?.PUBLISHABLE_KEY || '';
        let localServiceRoleKey = localStatus?.SERVICE_ROLE_KEY || '';
        const ready = reportedUrl && isLocalSupabaseEndpoint(reportedUrl.href) && localKey && isLocalAuthHealthy(reportedUrl.origin);

        if (!ready) {
            if (!dockerEngineAvailable()) {
                console.error('Docker Engine is not reachable. Install or open Docker Desktop, wait until the engine is running, confirm `docker info` succeeds, then run `npm run electron:dev` again. The isolated Supabase development database cannot start without Docker. No production credentials were loaded.');
                process.exit(1);
            }
            console.log('Starting the isolated local Supabase services for development...');
            const started = spawnSync(process.execPath, [cli, 'start'], {
                cwd: workdir,
                env,
                encoding: 'utf8',
                timeout: 300_000,
                windowsHide: true,
                maxBuffer: 8 * 1024 * 1024,
            });
            if (started.error || started.status !== 0) {
                if (started.stdout?.trim()) console.error(started.stdout.trim());
                if (started.stderr?.trim()) console.error(started.stderr.trim());
                console.error('Could not start the isolated development database. Make sure Docker Desktop is running, then retry. No production credentials were loaded.');
                process.exit(1);
            }
            localStatus = readLocalSupabaseStatus(cli, workdir);
            reportedUrl = typeof localStatus?.API_URL === 'string' ? new URL(localStatus.API_URL) : null;
            localKey = localStatus?.ANON_KEY || localStatus?.PUBLISHABLE_KEY || '';
            localServiceRoleKey = localStatus?.SERVICE_ROLE_KEY || '';
        }

        if (!reportedUrl || !isLocalSupabaseEndpoint(reportedUrl.href) || !localKey || !localServiceRoleKey) {
            console.error('The isolated development database did not become ready. Start Docker Desktop, run `npx supabase start`, then retry. No production credentials were loaded.');
            process.exit(1);
        }
        applyDevelopmentMigrations(cli, workdir);
        if (!isLocalAuthHealthy(reportedUrl.origin)) {
            console.error('The local Supabase Auth service is not responding yet. Wait for Docker Desktop services to finish starting, then retry. No production credentials were loaded.');
            process.exit(1);
        }
        if (!isDevelopmentSchemaHealthy(reportedUrl.origin, localServiceRoleKey)) {
            console.error('The local development database schema is incomplete. The app will not start until its isolated development migrations have been applied.');
            process.exit(1);
        }

        // Use the CLI-reported local endpoint and matching public key, never a
        // stale key or an endpoint copied from the production installation.
        env.SUPABASE_URL = reportedUrl.origin;
        env.SUPABASE_ANON_KEY = localKey;
        // This key is issued by the local Supabase CLI and exists only in the
        // Electron main-process environment; it is never written to .env or
        // exposed through Vite's VITE_ variables.
        env.LE_LOCAL_SUPABASE_SERVICE_ROLE_KEY = localServiceRoleKey;
        console.log('Verified the isolated local Supabase Auth, database schema, and local admin access.');
    } catch {
        console.error('Could not verify the isolated local development database. Start Docker Desktop and run `npx supabase start` from the LE-SOFT project, then retry. No production credentials were loaded.');
        process.exit(1);
    }
}

env.VITE_SUPABASE_URL = env.SUPABASE_URL;
env.VITE_SUPABASE_ANON_KEY = env.SUPABASE_ANON_KEY;
env.VITE_LE_SOFT_ENVIRONMENT = mode;
const viteArgs = viteOnly ? process.argv.slice(4) : [];
const requestedPortIndex = viteArgs.findIndex((argument) => argument === '--port');
const port = requestedPortIndex >= 0 ? Number(viteArgs[requestedPortIndex + 1]) : findAvailableVitePort();
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Vite port must be a valid TCP port.');
env.VITE_PORT = String(port);
env.VITE_DEV_SERVER_URL = `http://127.0.0.1:${port}`;
console.log(`Vite development server selected port ${port}.`);

const concurrently = resolvePackageBin('concurrently', 'concurrently');
const command = viteOnly
    ? [resolvePackageBin('vite', 'vite'), ...viteArgs]
    : [concurrently, '-k', 'vite', 'npm run electron:build'];
const child = spawn(process.execPath, command, {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
});
let shuttingDown = false;
function forwardSignal(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    try { child.kill(signal); } catch {}
}
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
child.on('error', (error) => { console.error('Could not start local Electron environment:', error.message); process.exitCode = 1; });
child.on('close', (code, signal) => {
    if (signal && !shuttingDown) {
        console.error(`Local Electron environment terminated by signal ${signal}.`);
        process.exitCode = 1;
        return;
    }
    process.exitCode = code ?? 1;
});
