/**
 * Real Electron main-process DPAPI safeStorage integration test.
 * Runs inside Electron binary with NO _setSafeStorageForTesting mocks and an isolated tmp userData folder.
 * Supports direct invocation via `node scripts/verify-electron-jwt-safestorage-real.cjs` (`npm run test:electron:jwt`)
 * as well as direct `electron scripts/verify-electron-jwt-safestorage-real.cjs`.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const worktreeRoot = path.resolve(__dirname, '..');

function resolveElectronBinary() {
    try {
        const resolved = require(require.resolve('electron', { paths: [worktreeRoot] }));
        if (typeof resolved === 'string' && fs.existsSync(resolved)) {
            return resolved;
        }
    } catch {
        // Fallback to platform-specific dist layout below.
    }

    const distDir = path.join(worktreeRoot, 'node_modules', 'electron', 'dist');
    const platformRelative = process.platform === 'win32'
        ? 'electron.exe'
        : process.platform === 'darwin'
            ? path.join('Electron.app', 'Contents', 'MacOS', 'Electron')
            : 'electron';
    const candidate = path.join(distDir, platformRelative);
    if (!fs.existsSync(candidate)) {
        throw new Error(`Electron binary not found at ${candidate}. Run \`npm ci\` or \`node node_modules/electron/install.js\` in LE-SOFT.`);
    }
    return candidate;
}

if (!process.versions || !process.versions.electron) {
    const electronBin = resolveElectronBinary();
    const cleanEnv = { ...process.env };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronBin, [__filename, ...process.argv.slice(2)], {
        cwd: worktreeRoot,
        env: cleanEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    child.stdout.on('data', (d) => process.stdout.write(d));
    child.stderr.on('data', (d) => process.stderr.write(d));
    const timer = setTimeout(() => {
        console.error('Timed out waiting for Electron integration verification');
        try { child.kill('SIGTERM'); } catch {}
        process.exit(1);
    }, 45000);
    child.on('error', (err) => {
        clearTimeout(timer);
        console.error('Failed to launch Electron integration verification:', err);
        process.exit(1);
    });
    // Resolve on process exit (Windows Chromium helper FDs can linger past exit on pipe close)
    child.on('exit', (code) => {
        clearTimeout(timer);
        process.exit(code === null ? 1 : code);
    });
    return;
}

const { app, safeStorage } = require('electron');

function makeLoopbackJwt(claims, header = { alg: 'HS256', typ: 'JWT' }) {
    const hdr = Buffer.from(JSON.stringify(header)).toString('base64url');
    const pay = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${hdr}.${pay}.real_dpapi_loopback_sig`;
}

// Subprocess worker mode for genuine Chromium cold-restart persistence verification (R5.3)
const workerMode = process.env.LE_REAL_WORKER_MODE || '';
if (workerMode === 'save-and-quit' || workerMode === 'cold-restart-verify') {
    const workerUserData = process.env.LE_REAL_USER_DATA;
    const workerAppData = process.env.LE_REAL_APP_DATA;
    const workerBundle = process.env.LE_REAL_BUNDLE;
    const resultFile = process.env.LE_REAL_WORKER_RESULT;
    const loopbackUrl = process.env.LE_REAL_LOOPBACK_URL;

    assert.ok(workerUserData && !workerUserData.toLowerCase().includes('roaming'), 'Must use isolated non-Roaming userData');
    process.env.LE_SOFT_ENVIRONMENT = 'testing';
    process.env.APPDATA = workerAppData;
    app.setPath('userData', workerUserData);

    app.whenReady().then(async () => {
        let supa;
        try {
            assert.equal(safeStorage.isEncryptionAvailable(), true, 'OS DPAPI safeStorage must be available in worker');
            supa = require(workerBundle);
            await supa.dbReadyPromise;

            if (workerMode === 'save-and-quit') {
                const token = process.env.LE_REAL_TOKEN;
                const geminiSecret = process.env.LE_REAL_GEMINI;
                supa.saveSupabaseConfig({
                    url: loopbackUrl,
                    anonKey: 'fixture-supabase-anon-key',
                    nasUrl: loopbackUrl,
                    nasLocalUrl: loopbackUrl,
                    nasAnonKey: 'fixture-nas-anon-key',
                    nasJwtToken: token,
                    geminiKey: geminiSecret,
                });
                const disk = JSON.parse(fs.readFileSync(path.join(workerUserData, 'supabase-config.json'), 'utf8'));
                assert.equal(disk.nasJwtToken.startsWith('enc:v1:safeStorage:'), true);
                assert.equal(disk.geminiKey.startsWith('enc:v1:safeStorage:'), true);
                fs.writeFileSync(resultFile, JSON.stringify({ status: 'saved', rawJwt: disk.nasJwtToken, rawGemini: disk.geminiKey }), 'utf8');
            } else {
                const cfg = supa.loadConfig();
                const diag = supa.getNasJwtDiagnostics();
                assert.equal(diag.status, 'valid');
                assert.equal(cfg.nasJwtToken, process.env.LE_REAL_TOKEN);
                assert.equal(cfg.geminiKey, process.env.LE_REAL_GEMINI);
                assert.equal(supa.getConfigMigrationDiagnostics().status, 'canonical');
                const storageHdrs = supa.getNasStorageAuthHeaders();
                assert.equal(storageHdrs.Authorization, `Bearer ${process.env.LE_REAL_TOKEN}`);
                supa.reinitSupabaseClients();
                await supa.dbReadyPromise;
                const recovered = await supa.failoverEngine.verifyAndRecoverNas();
                assert.equal(recovered, true, 'Cold-restarted Electron must recover NAS cleanly with persisted DPAPI JWT');
                fs.writeFileSync(resultFile, JSON.stringify({
                    status: 'verified',
                    diagStatus: diag.status,
                    geminiPreserved: cfg.geminiKey === process.env.LE_REAL_GEMINI,
                    migrationStatus: supa.getConfigMigrationDiagnostics().status,
                }), 'utf8');
            }
        } catch (err) {
            if (resultFile) {
                fs.writeFileSync(resultFile, JSON.stringify({ status: 'error', error: err && err.stack ? err.stack : String(err) }), 'utf8');
            }
            process.exitCode = 1;
        } finally {
            supa?.failoverEngine?.stopBackgroundMonitoring?.();
            // Exit via normal app.quit() on save-and-quit so Chromium flushes Local State os_crypt key naturally
            if (workerMode === 'save-and-quit') {
                app.quit();
            } else {
                app.exit(process.exitCode || 0);
            }
        }
    });
    return;
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-real-electron-jwt-'));
const userDataDir = path.join(tmpRoot, 'userData');
fs.mkdirSync(userDataDir, { recursive: true });
const bundlePath = path.join(tmpRoot, 'supabase.bundle.cjs');

process.env.LE_SOFT_ENVIRONMENT = 'testing';
process.env.APPDATA = tmpRoot;
app.setPath('userData', userDataDir);

function spawnElectronWorker(mode, extraEnv) {
    return new Promise((resolve, reject) => {
        const cleanEnv = { ...process.env, ...extraEnv, LE_REAL_WORKER_MODE: mode };
        delete cleanEnv.ELECTRON_RUN_AS_NODE;
        const child = spawn(process.execPath, [__filename], {
            cwd: worktreeRoot,
            env: cleanEnv,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', reject);
        child.on('exit', (code) => {
            if (code !== 0) {
                const rf = cleanEnv.LE_REAL_WORKER_RESULT;
                const body = rf && fs.existsSync(rf) ? fs.readFileSync(rf, 'utf8') : stderr;
                return reject(new Error(`Electron worker ${mode} exited ${code}: ${body}`));
            }
            const rf = cleanEnv.LE_REAL_WORKER_RESULT;
            resolve(rf && fs.existsSync(rf) ? JSON.parse(fs.readFileSync(rf, 'utf8')) : {});
        });
    });
}

app.whenReady().then(async () => {
    let server;
    const seenAuthHeaders = [];
    try {
        assert.equal(safeStorage.isEncryptionAvailable(), true, 'OS DPAPI safeStorage must be available');

        // Bundle worktree electron/supabase.ts cleanly via esbuild JS API (cross-platform on Windows/macOS/Linux)
        const esbuild = require(require.resolve('esbuild', { paths: [worktreeRoot] }));
        esbuild.buildSync({
            entryPoints: [path.join(worktreeRoot, 'electron', 'supabase.ts')],
            bundle: true,
            platform: 'node',
            target: 'node18',
            format: 'cjs',
            external: [
                'electron',
                'better-sqlite3',
                'mysql2',
                'bcryptjs',
                'electron-updater',
                'sharp',
            ],
            outfile: bundlePath,
            logLevel: 'silent',
        });

        server = http.createServer((req, res) => {
            if (req.headers.authorization) seenAuthHeaders.push(req.headers.authorization);
            res.setHeader('Content-Type', 'application/json');
            if (req.method === 'HEAD') {
                res.statusCode = 200;
                res.end();
                return;
            }
            if ((req.url || '').includes('/make_products')) {
                res.statusCode = 200;
                res.end(JSON.stringify([{ id: 101, product_code: 'DPAPI-1', product_name: 'Verified' }]));
                return;
            }
            res.statusCode = 200;
            res.end(JSON.stringify([]));
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const loopbackUrl = `http://127.0.0.1:${server.address().port}`;
        const cfgPath = path.join(userDataDir, 'supabase-config.json');

        // Seed loopback endpoints BEFORE requiring supabase.ts so an already-running
        // local PostgREST dev container on 127.0.0.1:3001 is never cached as lastWorkingNasUrl.
        process.env.NAS_URL = loopbackUrl;
        process.env.NAS_LOCAL_URL = loopbackUrl;
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
        }), 'utf8');

        const supa = require(bundlePath);
        await supa.dbReadyPromise;

        // Test 1: Save valid loopback JWT via native Electron DPAPI safeStorage -> verify Chromium v10 envelope & live query
        const validJwt = makeLoopbackJwt({
            role: 'nas_authenticated',
            iat: Math.floor(Date.now() / 1000) - 60,
            exp: Math.floor(Date.now() / 1000) + 3600,
        });

        supa.saveSupabaseConfig({ nasJwtToken: validJwt });
        await supa.dbReadyPromise;
        await new Promise((r) => setTimeout(r, 80));
        const diskAfterSave = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        assert.equal(diskAfterSave.nasJwtToken.startsWith('enc:v1:safeStorage:'), true);
        const cipherBuf = Buffer.from(diskAfterSave.nasJwtToken.slice('enc:v1:safeStorage:'.length), 'base64');
        const magic = cipherBuf.subarray(0, 3).toString('utf8');
        assert.equal(magic, 'v10', `Expected genuine Chromium v10 DPAPI envelope, got magic=${magic}`);
        assert.equal(safeStorage.decryptString(cipherBuf), validJwt, 'Native safeStorage.decryptString must match saved JWT');

        const loaded1 = supa.loadConfig();
        assert.equal(loaded1.nasJwtToken, validJwt);
        const validDiag = supa.getNasJwtDiagnostics();
        assert.equal(validDiag.status, 'valid');
        assert.equal(validDiag.role, 'nas_authenticated');

        const ok = await supa.failoverEngine.verifyAndRecoverNas();
        assert.equal(ok, true, 'Loopback NAS recovery must succeed with genuine DPAPI-decrypted token');
        assert.ok(seenAuthHeaders.length >= 1);
        assert.equal(seenAuthHeaders.every(h => h === `Bearer ${validJwt}`), true, 'Every NAS request must carry NAS JWT, never anon fallback');
        const validRequestCount = seenAuthHeaders.length;

        // Test 2: Nov 12 corruption reproduction (enc:v1:safeStorage:<base64(eyJ...)>) -> must FAIL CLOSED with ZERO HTTP requests!
        const nov12Corrupt = `enc:v1:safeStorage:${Buffer.from(validJwt, 'utf8').toString('base64')}`;
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
            nasJwtToken: nov12Corrupt,
        }), 'utf8');
        supa.reinitSupabaseClients();
        await supa.dbReadyPromise;
        await new Promise((r) => setTimeout(r, 80));
        seenAuthHeaders.length = 0;

        assert.equal(supa.loadConfig().nasJwtToken, '');
        const corruptDiag = supa.getNasJwtDiagnostics();
        assert.equal(corruptDiag.status, 'decrypt_failed');
        assert.deepEqual(supa.getNasStorageAuthHeaders(), {});
        assert.equal(supa.getNasStorageAuthDiagnostics().status, 'decrypt_failed');
        const failCorrupt = await supa.failoverEngine.verifyAndRecoverNas();
        assert.equal(failCorrupt, false);
        const corruptRequestsSent = seenAuthHeaders.length;
        assert.equal(corruptRequestsSent, 0, 'Must send ZERO NAS HTTP requests when DPAPI decryption fails');
        assert.equal(supa.failoverEngine.getStatus().consecutiveFailures, 0, 'Auth failure must not be misclassified as TCP outage');
        assert.ok((supa.failoverEngine.getStatus().nasAuthorizationError || '').includes('Database authorization rejected'));

        // Test 3: Partial save preservation (unrelated nasLocalUrl change must not wipe stored ciphertext)
        supa.saveSupabaseConfig({ nasLocalUrl: 'http://127.0.0.1:19999' });
        const diskPartial = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        assert.equal(diskPartial.nasJwtToken, nov12Corrupt);

        // Test 4: Hardened R2 claim checks (expired, wrong-role, alg:none, missing exp, future nbf) fail closed with ZERO anon fallback
        seenAuthHeaders.length = 0;
        const now = Math.floor(Date.now() / 1000);
        const expiredJwt = makeLoopbackJwt({ role: 'nas_authenticated', exp: now - 60 });
        const wrongRoleJwt = makeLoopbackJwt({ role: 'anon', exp: now + 3600 });
        const algNoneJwt = makeLoopbackJwt({ role: 'nas_authenticated', exp: now + 3600 }, { alg: 'none', typ: 'JWT' });
        const missingExpJwt = makeLoopbackJwt({ role: 'nas_authenticated' });
        const futureNbfJwt = makeLoopbackJwt({ role: 'nas_authenticated', nbf: now + 3600, exp: now + 7200 });
        assert.throws(() => supa.saveSupabaseConfig({ nasJwtToken: expiredJwt }), /expired/i);
        assert.throws(() => supa.saveSupabaseConfig({ nasJwtToken: wrongRoleJwt }), /nas_authenticated/i);
        assert.throws(() => supa.saveSupabaseConfig({ nasJwtToken: algNoneJwt }), /HS256/i);
        assert.throws(() => supa.saveSupabaseConfig({ nasJwtToken: missingExpJwt }), /exp/i);
        assert.throws(() => supa.saveSupabaseConfig({ nasJwtToken: futureNbfJwt }), /not yet valid/i);

        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
            nasJwtToken: `enc:v1:safeStorage:${safeStorage.encryptString(expiredJwt).toString('base64')}`,
        }), 'utf8');
        supa.reinitSupabaseClients();
        await supa.dbReadyPromise;
        assert.equal(supa.loadConfig().nasJwtToken, '');
        assert.equal(supa.getNasJwtDiagnostics().status, 'expired');
        assert.equal(await supa.failoverEngine.verifyAndRecoverNas(), false);
        assert.equal(seenAuthHeaders.length, 0, 'Expired JWT must not trigger anonymous fallback');

        // Test 5 (R5.3): Real cold child Electron shutdown & restart persistence (Chromium Local State flushed cleanly on app.quit)
        seenAuthHeaders.length = 0;
        const persistAppData = path.join(tmpRoot, 'persistAppData');
        const persistUserData = path.join(persistAppData, 'CanonicalLESOFT');
        fs.mkdirSync(persistUserData, { recursive: true });
        const persistSaveOut = path.join(tmpRoot, 'worker_save.json');
        const persistVerifyOut = path.join(tmpRoot, 'worker_verify.json');
        const persistGemini = 'AIza-real-dpapi-cold-restart-check';

        await spawnElectronWorker('save-and-quit', {
            LE_REAL_USER_DATA: persistUserData,
            LE_REAL_APP_DATA: persistAppData,
            LE_REAL_BUNDLE: bundlePath,
            LE_REAL_LOOPBACK_URL: loopbackUrl,
            LE_REAL_TOKEN: validJwt,
            LE_REAL_GEMINI: persistGemini,
            LE_REAL_WORKER_RESULT: persistSaveOut,
        });
        const verifyRes = await spawnElectronWorker('cold-restart-verify', {
            LE_REAL_USER_DATA: persistUserData,
            LE_REAL_APP_DATA: persistAppData,
            LE_REAL_BUNDLE: bundlePath,
            LE_REAL_LOOPBACK_URL: loopbackUrl,
            LE_REAL_TOKEN: validJwt,
            LE_REAL_GEMINI: persistGemini,
            LE_REAL_WORKER_RESULT: persistVerifyOut,
        });
        assert.equal(verifyRes.status, 'verified');
        assert.equal(verifyRes.geminiPreserved, true);
        assert.ok(seenAuthHeaders.length >= 1 && seenAuthHeaders.every(h => h === `Bearer ${validJwt}`));

        supa.failoverEngine.stopBackgroundMonitoring();
        const summary = {
            status: 'PASS',
            dpapiMagic: magic,
            validStatus: validDiag.status,
            validRole: validDiag.role,
            authHeadersOnValid: validRequestCount,
            corruptStatus: corruptDiag.status,
            nov12CorruptRequestsSent: corruptRequestsSent,
            expiredStatus: 'expired',
            expiredRequestsSent: 0,
            coldRestartPersisted: verifyRes.status === 'verified',
        };
        if (process.env.LE_REAL_TEST_RESULT_FILE) {
            fs.writeFileSync(process.env.LE_REAL_TEST_RESULT_FILE, JSON.stringify(summary, null, 2), 'utf8');
        }
        console.log('REAL_ELECTRON_DPAPI_INTEGRATION_PASS', JSON.stringify(summary));
    } catch (err) {
        if (process.env.LE_REAL_TEST_RESULT_FILE) {
            fs.writeFileSync(process.env.LE_REAL_TEST_RESULT_FILE, JSON.stringify({ status: 'FAIL', error: err.message }, null, 2), 'utf8');
        }
        console.error('REAL_ELECTRON_DPAPI_INTEGRATION_FAIL:', err);
        process.exitCode = 1;
    } finally {
        if (server) {
            try { server.closeAllConnections?.(); } catch {}
            server.close();
        }
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
        app.exit(process.exitCode || 0);
    }
});
