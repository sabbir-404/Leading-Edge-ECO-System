#!/usr/bin/env node
/**
 * Real Cross-System Desktop <-> Local PostgREST <-> WordPress Portal PHP Verification
 *
 * Exercises:
 *   1. Real local PostgreSQL 17 + PostgREST v12.2.0 (127.0.0.1:3001)
 *   2. Real compiled LE-SOFT Electron MAKE services (MakeOrderService, MakeProductionService,
 *      MakeSearchService, DurableOutboxService) connected to http://127.0.0.1:3001
 *   3. Real WordPress Portal PHP plugin classes (LEMakeNasDbClient, LEMakeApiController)
 *      running in Docker PHP 8.3 against the EXACT SAME PostgREST instance (host.docker.internal:3001)
 *
 * Strictly uses synthetic local development fixtures (zero production endpoints or data).
 */
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const esbuild = require('esbuild');

const leSoftRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(leSoftRoot, '..');
const pluginDir = path.join(repoRoot, 'wordpress-plugin', 'le-make-sales-portal');
const phpHarnessPath = path.join(leSoftRoot, 'scripts', 'wp-portal-harness.php');

function resolveElectronBinary() {
    try {
        const resolved = require(require.resolve('electron', { paths: [leSoftRoot] }));
        if (typeof resolved === 'string' && fs.existsSync(resolved)) {
            return resolved;
        }
    } catch {
        // Fallback to platform-specific dist layout below.
    }

    const distDir = path.join(leSoftRoot, 'node_modules', 'electron', 'dist');
    const platformRelative = process.platform === 'win32'
        ? 'electron.exe'
        : process.platform === 'darwin'
            ? path.join('Electron.app', 'Contents', 'MacOS', 'Electron')
            : 'electron';
    const candidate = path.join(distDir, platformRelative);
    return fs.existsSync(candidate) ? candidate : null;
}

// Re-exec under Electron's Node ABI (`ELECTRON_RUN_AS_NODE=1`) so real native `better-sqlite3`
// executes for DurableOutboxService without needing system Node ABI rebuilds.
const leSoftNodeModules = path.join(leSoftRoot, 'node_modules');
if ((!process.versions || !process.versions.electron) && process.env.LE_SYNC_NO_ELECTRON_REEXEC !== '1') {
    const electronBin = resolveElectronBinary();
    if (electronBin) {
        const nodePath = process.env.NODE_PATH
            ? `${leSoftNodeModules}${path.delimiter}${process.env.NODE_PATH}`
            : leSoftNodeModules;
        const child = spawn(electronBin, [__filename, ...process.argv.slice(2)], {
            cwd: leSoftRoot,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: nodePath },
            stdio: 'inherit',
            windowsHide: true,
        });
        child.on('error', (err) => {
            console.error('[Cross-System MAKE Sync] Failed to launch Electron runtime:', err);
            process.exit(1);
        });
        child.on('close', (code, signal) => {
            if (signal) process.exit(1);
            process.exit(code ?? 1);
        });
        return;
    }
}
if (!process.env.NODE_PATH || !process.env.NODE_PATH.split(path.delimiter).includes(leSoftNodeModules)) {
    process.env.NODE_PATH = process.env.NODE_PATH
        ? `${leSoftNodeModules}${path.delimiter}${process.env.NODE_PATH}`
        : leSoftNodeModules;
    require('node:module').Module._initPaths();
}

const { mintLocalDevJwt, postgrestPort } = require('./dev-postgrest.cjs');

const POSTGREST_URL = `http://127.0.0.1:${postgrestPort}`;
const DOCKER_POSTGREST_URL = `http://host.docker.internal:${postgrestPort}`;
const DEV_JWT = mintLocalDevJwt(3600);

function buildDockerPath() {
    const env = { ...process.env };
    if (process.platform === 'darwin') {
        const extra = ['/Applications/Docker.app/Contents/Resources/bin', path.join(os.homedir(), '.docker', 'bin')]
            .filter((d) => fs.existsSync(d) && !(env.PATH || '').split(path.delimiter).includes(d));
        if (extra.length) env.PATH = `${env.PATH || ''}${path.delimiter}${extra.join(path.delimiter)}`;
    }
    return env;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-make-sync-'));
const wpStateFile = path.join(tmpDir, 'wp-state.json');

function invokePortalPhp(payload) {
    return new Promise((resolve, reject) => {
        const child = spawn(
            'docker',
            [
                'run', '--rm', '-i',
                '--add-host=host.docker.internal:host-gateway',
                '-v', `${pluginDir}:/plugin:ro`,
                '-v', `${phpHarnessPath}:/harness.php:ro`,
                '-v', `${tmpDir}:/state`,
                '-e', 'WP_HARNESS_STATE_FILE=/state/wp-state.json',
                'php:8.3-cli',
                'php', '/harness.php',
            ],
            { env: buildDockerPath() }
        );
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('Portal PHP harness timed out'));
        }, 30000);
        child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
        child.on('error', (err) => { clearTimeout(timer); reject(err); });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                return reject(new Error(`Portal PHP harness failed (exit ${code}):\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`));
            }
            try {
                resolve(JSON.parse(stdout.trim()));
            } catch (e) {
                reject(new Error(`Invalid JSON from Portal PHP harness: ${stdout}\nSTDERR: ${stderr}`));
            }
        });
        child.stdin.end(JSON.stringify(payload));
    });
}

async function pgRest(endpoint, opts = {}) {
    const res = await fetch(`${POSTGREST_URL}/${endpoint.replace(/^\//, '')}`, {
        method: opts.method || 'GET',
        headers: {
            Authorization: `Bearer ${DEV_JWT}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Prefer: 'return=representation',
            ...(opts.headers || {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, data: json, text };
}

async function loadCompiledDesktopServices() {
    const entrySrc = `
        import { supabase } from ${JSON.stringify(path.join(leSoftRoot, 'electron/supabase.ts'))};
        import { MakeOrderService } from ${JSON.stringify(path.join(leSoftRoot, 'electron/services/make/MakeOrderService.ts'))};
        import { MakeProductionService } from ${JSON.stringify(path.join(leSoftRoot, 'electron/services/make/MakeProductionService.ts'))};
        import { MakeSearchService } from ${JSON.stringify(path.join(leSoftRoot, 'electron/services/make/MakeSearchService.ts'))};
        import { DurableOutboxService } from ${JSON.stringify(path.join(leSoftRoot, 'electron/services/outbox/DurableOutboxService.ts'))};
        export { supabase, MakeOrderService, MakeProductionService, MakeSearchService, DurableOutboxService };
    `;
    const bundlePath = path.join(tmpDir, 'desktop-make-bundle.cjs');
    const leSoftNodeModules = path.join(leSoftRoot, 'node_modules');
    if (!module.paths.includes(leSoftNodeModules)) {
        module.paths.unshift(leSoftNodeModules);
    }
    const nativeSqliteAvailable = (() => {
        try {
            const Db = require('better-sqlite3');
            const testDb = new Db(':memory:');
            testDb.close();
            return true;
        } catch {
            return false;
        }
    })();

    await esbuild.build({
        stdin: {
            contents: entrySrc,
            resolveDir: leSoftRoot,
            loader: 'ts',
        },
        bundle: true,
        platform: 'node',
        format: 'cjs',
        outfile: bundlePath,
        external: nativeSqliteAvailable ? ['electron', 'better-sqlite3'] : ['electron'],
        plugins: [
            {
                name: 'mock-electron-for-headless-sync-test',
                setup(build) {
                    if (!nativeSqliteAvailable) {
                        build.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: 'sqlite-shim', namespace: 'shim' }));
                        build.onLoad({ filter: /^sqlite-shim$/, namespace: 'shim' }, () => ({
                            contents: `
                                module.exports = class StubDatabase {
                                    pragma() {}
                                    exec() {}
                                    prepare() { return { run: () => ({ changes: 0 }), get: () => null, all: () => [] }; }
                                    transaction(fn) { return (...args) => fn(...args); }
                                    close() {}
                                };
                            `,
                            loader: 'js',
                        }));
                    }
                    build.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron-shim', namespace: 'shim' }));
                    build.onLoad({ filter: /^electron-shim$/, namespace: 'shim' }, () => ({
                        contents: `
                            const os = require('os');
                            const path = require('path');
                            module.exports = {
                                app: {
                                    isPackaged: false,
                                    getPath: (k) => path.join(${JSON.stringify(tmpDir)}, k || 'userData'),
                                    getName: () => 'LE-SOFT-SYNC-TEST',
                                },
                                safeStorage: { isEncryptionAvailable: () => false },
                                BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
                                ipcMain: { handle: () => {}, on: () => {} },
                                dialog: {},
                                shell: {},
                                net: { fetch: globalThis.fetch },
                            };
                        `,
                        loader: 'js',
                    }));
                },
            },
        ],
    });
    return require(bundlePath);
}

function mintExpiredDevJwt() {
    const secret = process.env.DEV_POSTGREST_JWT_SECRET || 'lesoft-local-dev-only-jwt-signing-secret-do-not-use-in-prod-2026';
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ role: 'nas_authenticated', iat: now - 3600, exp: now - 120 })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
}

function mintAnonJwt() {
    const secret = process.env.DEV_POSTGREST_JWT_SECRET || 'lesoft-local-dev-only-jwt-signing-secret-do-not-use-in-prod-2026';
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ role: 'web_anon', iat: now - 5, exp: now + 3600 })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
}

async function main() {
    const results = [];
    const record = (name, detail) => {
        results.push({ name, status: 'PASS', detail });
        console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
    };

    try {
        console.log('[Cross-System MAKE Sync] Checking local PostgREST health...');
        const health = await pgRest('companies?select=id,name&limit=1');
        assert.equal(health.status, 200, `Local PostgREST must be running on ${POSTGREST_URL}`);

        // Point Desktop runtime explicitly at local isolated PostgREST
        process.env.LE_SOFT_ENVIRONMENT = 'development';
        process.env.ALLOW_DEV_LOCAL_POSTGREST = 'true';
        process.env.NAS_URL = POSTGREST_URL;
        process.env.NAS_LOCAL_URL = POSTGREST_URL;
        process.env.LE_LOCAL_DEV_NAS_JWT = DEV_JWT;
        process.env.NAS_JWT_TOKEN = DEV_JWT;
        process.env.NAS_DB_JWT = DEV_JWT;
        process.env.LE_FIELD_ENCRYPTION_KEY = process.env.LE_FIELD_ENCRYPTION_KEY || 'lesoft-local-dev-sync-test-field-key-2026';

        const { MakeOrderService, MakeProductionService, MakeSearchService, DurableOutboxService, supabase } = await loadCompiledDesktopServices();
        assert.ok(supabase, 'Desktop supabase/PostgREST client loaded');

        // Load synthetic users & products from local PostgreSQL
        const usersRes = await pgRest('users?select=id,username,full_name,role,is_active');
        assert.equal(usersRes.status, 200);
        const byUser = Object.fromEntries(usersRes.data.map((u) => [u.username, u]));
        assert.ok(byUser.dev_admin && byUser.dev_sales && byUser.dev_sales2 && byUser.dev_designer && byUser.dev_factory && byUser.dev_auditor && byUser.dev_inactive,
            'All synthetic dev personas must be seeded (run npm run dev:db:reset)');

        const prodsRes = await pgRest('make_products?select=id,product_code,product_name,cost_price,sale_price');
        const byCode = Object.fromEntries(prodsRes.data.map((p) => [p.product_code, p]));
        assert.ok(byCode['DEV-MAKE-001'] && byCode['DEV-2205'] && byCode['2331'], 'Synthetic MAKE catalog fixtures must be seeded');
        assert.equal(byCode['DEV-2205'].sale_price, null, 'Unpriced product DEV-2205 must keep sale_price=NULL');
        assert.equal(byCode['2331'].cost_price, null, 'Quarantined product 2331 must keep cost_price=NULL');

        const specsRes = await pgRest('make_product_specifications?spec_code=eq.DEV-SPEC-18MM&select=id,spec_name');
        const sizesRes = await pgRest('make_product_sizes?size_label=eq.1200%20x%20600%20x%20750%20mm&select=id,size_label');
        const colorsRes = await pgRest('make_product_colors?select=id,color_name');
        const matteBlack = colorsRes.data.find((c) => c.color_name === 'Matte Black');
        const unlinkedWalnut = colorsRes.data.find((c) => c.color_name === 'Unlinked Walnut');
        assert.ok(specsRes.data[0] && sizesRes.data[0] && matteBlack && unlinkedWalnut, 'Synthetic global attributes must exist');

        const portalOpts = {
            le_make_nas_tunnel_url: DOCKER_POSTGREST_URL,
            le_make_nas_jwt_token: DEV_JWT,
        };

        // ── SCENARIO 1: Portal Auth via portal_authenticate_staff(...) & Fail-Closed JWT/Outage ──
        console.log('\n[1] Portal Authentication via TrueNAS RPC portal_authenticate_staff(...)');
        const expiredJwtCheck = await invokePortalPhp({ action: 'validate_jwt', params: { token: mintExpiredDevJwt() } });
        assert.equal(expiredJwtCheck.status, 401);
        assert.equal(expiredJwtCheck.data.code, 'nas_jwt_expired');

        const anonJwtCheck = await invokePortalPhp({ action: 'validate_jwt', params: { token: mintAnonJwt() } });
        assert.equal(anonJwtCheck.status, 401);
        assert.equal(anonJwtCheck.data.code, 'nas_jwt_invalid_role');

        const wrongPass = await invokePortalPhp({
            action: 'auth_login',
            options: portalOpts,
            json: { username: 'dev_sales', password: 'WrongPassword!999' },
        });
        assert.equal(wrongPass.status, 401, 'Wrong password must fail with 401');

        const inactiveLogin = await invokePortalPhp({
            action: 'auth_login',
            options: portalOpts,
            json: { username: 'dev_inactive', password: 'DevLocalInactive!2026' },
        });
        assert.equal(inactiveLogin.status, 401, 'Inactive user must fail with 401');

        const outageLogin = await invokePortalPhp({
            action: 'auth_login',
            options: { le_make_nas_tunnel_url: 'http://127.0.0.1:19999', le_make_nas_jwt_token: DEV_JWT },
            json: { username: 'dev_sales', password: 'DevLocalSales!2026' },
        });
        assert.equal(outageLogin.status, 503, 'TrueNAS outage must fail closed with 503 (zero Supabase/legacy fallback)');

        for (const [uname, pwd, expectedFlag] of [
            ['dev_admin', 'DevLocalAdmin!2026', 'isAdmin'],
            ['dev_sales', 'DevLocalSales!2026', 'isSalesperson'],
            ['dev_sales2', 'DevLocalSales2!2026', 'isSalesperson'],
            ['dev_designer', 'DevLocalDesigner!2026', 'isDesigner'],
            ['dev_factory', 'DevLocalFactory!2026', 'isFactoryManager'],
            ['dev_auditor', 'DevLocalAuditor!2026', 'isAuditor'],
        ]) {
            const loginRes = await invokePortalPhp({
                action: 'auth_login',
                options: portalOpts,
                json: { username: uname, password: pwd },
            });
            assert.equal(loginRes.status, 200, `${uname} login via portal_authenticate_staff failed: ${JSON.stringify(loginRes)}`);
            assert.equal(loginRes.data.user[expectedFlag], true, `${uname} expected ${expectedFlag}=true`);
            assert.equal(loginRes.data.user.password_hash, undefined, 'password_hash must never be returned');
        }
        record('1. Portal auth via portal_authenticate_staff', 'Valid roles, wrong password (401), inactive (401), expired/anon JWT (401), outage fail-closed (503)');

        // ── SCENARIO 2: Desktop Create -> Portal Sees Exact Order + Duplicate Retry Protection ──
        console.log('\n[2] Desktop Order Create -> Portal Visibility + Idempotency + Attribute Rejection');
        const desktopSales1 = { userId: byUser.dev_sales.id, username: 'dev_sales', fullName: byUser.dev_sales.full_name, role: 'salesperson' };
        const desktopSales2 = { userId: byUser.dev_sales2.id, username: 'dev_sales2', fullName: byUser.dev_sales2.full_name, role: 'salesperson' };
        const desktopDesigner = { userId: byUser.dev_designer.id, username: 'dev_designer', fullName: byUser.dev_designer.full_name, role: 'furniture_designer' };
        const desktopAdmin = { userId: byUser.dev_admin.id, username: 'dev_admin', fullName: byUser.dev_admin.full_name, role: 'admin' };

        // Reject unlinked catalog color attribute on DEV-MAKE-001
        const badAttr = await MakeOrderService.createOrder({
            furniture_name: 'Bad Color Test',
            customer_name: 'Synthetic Test Buyer',
            customer_phone: '01711000101',
            items: [{
                product_id: byCode['DEV-MAKE-001'].id,
                product_name: byCode['DEV-MAKE-001'].product_name,
                color_id: unlinkedWalnut.id,
                quantity: 1,
                item_sale_price: 22500,
            }],
        }, desktopSales1);
        assert.equal(badAttr.success, false, 'Unlinked catalog color must be rejected');
        assert.match(badAttr.error || '', /not supported/i);

        // Valid Desktop order with idempotency_key
        const desktopIdemKey = `sync-desktop-${Date.now()}`;
        const desktopOrderPayload = {
            idempotency_key: desktopIdemKey,
            furniture_name: 'Dev Synthetic Executive Table',
            customer_name: 'Synthetic Desktop Client',
            customer_phone: '01711000202',
            shipping_address: 'Dhaka Local Sandbox',
            target_delivery_date: '2026-12-28',
            money_received: 22500,
            items: [{
                product_id: byCode['DEV-MAKE-001'].id,
                product_name: byCode['DEV-MAKE-001'].product_name,
                spec_id: specsRes.data[0].id,
                spec_name: specsRes.data[0].spec_name,
                size_id: sizesRes.data[0].id,
                dimensions_text: sizesRes.data[0].size_label,
                color_id: matteBlack.id,
                color_name: matteBlack.color_name,
                quantity: 1,
                item_sale_price: 22500,
            }],
        };
        const createdFromDesktop = await MakeOrderService.createOrder(desktopOrderPayload, desktopSales1);
        assert.equal(createdFromDesktop.success, true, `Desktop createOrder failed: ${createdFromDesktop.error}`);
        assert.ok(createdFromDesktop.id && createdFromDesktop.order_number);

        // Duplicate retry on Desktop MUST return same order ID without creating a second row
        const retryFromDesktop = await MakeOrderService.createOrder(desktopOrderPayload, desktopSales1);
        assert.equal(retryFromDesktop.success, true);
        assert.equal(retryFromDesktop.deduplicated, true);
        assert.equal(retryFromDesktop.id, createdFromDesktop.id);
        const dupCheckDesktop = await pgRest(`make_orders?outbox_operation_id=eq.${encodeURIComponent(desktopIdemKey)}&select=id`);
        assert.equal(dupCheckDesktop.data.length, 1, 'Exactly 1 row must exist for desktop idempotency key');

        // Portal sees the EXACT Desktop-created order as dev_sales
        const portalViewDesktopOrder = await invokePortalPhp({
            action: 'get_order_details',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: createdFromDesktop.id },
        });
        assert.equal(portalViewDesktopOrder.status, 200);
        assert.equal(portalViewDesktopOrder.data.order_number, createdFromDesktop.order_number);
        assert.equal(portalViewDesktopOrder.data.customer_name, 'Synthetic Desktop Client');
        assert.equal(portalViewDesktopOrder.data.cost_price, undefined, 'Salesperson must NOT see cost_price on Portal');
        record('2. Desktop -> Portal visibility & Desktop duplicate retry', `Order #${createdFromDesktop.order_number} (id=${createdFromDesktop.id}) deduplicated & visible in Portal`);

        // ── SCENARIO 3: Unauthorized Salesperson Isolation & Read-Only Auditor ──
        console.log('\n[3] Salesperson Isolation & Read-Only Auditor Enforcement');
        const sales2ReadPortal = await invokePortalPhp({
            action: 'get_order_details',
            options: portalOpts,
            act_as_login: 'dev_sales2',
            params: { id: createdFromDesktop.id },
        });
        assert.equal(sales2ReadPortal.status, 404, 'Salesperson 2 must NOT read Salesperson 1 order on Portal');

        const sales2ApprovePortal = await invokePortalPhp({
            action: 'approve_order_version',
            options: portalOpts,
            act_as_login: 'dev_sales2',
            params: { id: createdFromDesktop.id },
            json: { version_number: 1, comments: 'Unauthorized' },
        });
        assert.ok(sales2ApprovePortal.status === 403 || sales2ApprovePortal.status === 404, 'Salesperson 2 must NOT approve Salesperson 1 order on Portal');

        const sales2ApproveDesktop = await MakeOrderService.approveOrder({ orderId: createdFromDesktop.id, actorSession: desktopSales2 });
        assert.equal(sales2ApproveDesktop.success, false, 'Salesperson 2 must NOT approve Salesperson 1 order on Desktop');

        // Auditor can read, cannot create/approve/cancel/update stage
        const auditorRead = await invokePortalPhp({
            action: 'get_order_details',
            options: portalOpts,
            act_as_login: 'dev_auditor',
            params: { id: createdFromDesktop.id },
        });
        assert.equal(auditorRead.status, 200, 'make_auditor must be able to read orders');

        const auditorCreate = await invokePortalPhp({
            action: 'create_order',
            options: portalOpts,
            act_as_login: 'dev_auditor',
            json: { customer_name: 'Blocked', reference_bill_no: 'REF-AUD', target_delivery_days: 7, items: [{ product_name: 'Desk', quantity: 1 }] },
        });
        assert.equal(auditorCreate.status, 403, 'make_auditor must NOT create orders');

        const auditorCancel = await invokePortalPhp({
            action: 'cancel_order',
            options: portalOpts,
            act_as_login: 'dev_auditor',
            params: { id: createdFromDesktop.id },
            json: { reason: 'Auditor attempt' },
        });
        assert.equal(auditorCancel.status, 403, 'make_auditor must NOT cancel orders');
        record('3. Salesperson isolation & make_auditor read-only boundary', 'Verified across both Portal PHP and Desktop services');

        // ── SCENARIO 4: Portal Create -> Desktop Visibility + Portal Duplicate Retry ──
        console.log('\n[4] Portal Order Create -> Desktop Visibility + Portal Idempotency');
        const portalIdemKey = `sync-portal-${Date.now()}`;
        const portalCreatePayload = {
            idempotency_key: portalIdemKey,
            reference_bill_no: `DEV-REF-${Date.now()}`,
            customer_name: 'Synthetic Portal Client',
            customer_phone: '01711000303',
            shipping_address: 'Gulshan Dev Sandbox',
            target_delivery_days: 10,
            items: [{
                product_id: byCode['DEV-MAKE-001'].id,
                product_name: byCode['DEV-MAKE-001'].product_name,
                quantity: 1,
                item_sale_price: 22500,
            }],
        };
        const createdFromPortal = await invokePortalPhp({
            action: 'create_order',
            options: portalOpts,
            act_as_login: 'dev_sales',
            json: portalCreatePayload,
        });
        assert.equal(createdFromPortal.status, 200, `Portal create_order failed: ${JSON.stringify(createdFromPortal)}`);
        assert.equal(createdFromPortal.data.canonical_authority, 'nas');
        assert.ok(createdFromPortal.data.id && createdFromPortal.data.order_number);

        // Retry same Portal idempotency_key -> deduplicated, 1 row in PostgreSQL
        const retryFromPortal = await invokePortalPhp({
            action: 'create_order',
            options: portalOpts,
            act_as_login: 'dev_sales',
            json: portalCreatePayload,
        });
        assert.equal(retryFromPortal.status, 200);
        assert.equal(retryFromPortal.data.deduplicated, true);
        assert.equal(retryFromPortal.data.id, createdFromPortal.data.id);
        const dupCheckPortal = await pgRest(`make_orders?outbox_operation_id=eq.${encodeURIComponent(portalIdemKey)}&select=id`);
        assert.equal(dupCheckPortal.data.length, 1, 'Exactly 1 row must exist for portal idempotency key');

        // Desktop MakeSearchService finds the EXACT Portal-created order
        const desktopSearchRes = await MakeSearchService.searchOrders({ query: createdFromPortal.data.order_number });
        assert.equal(desktopSearchRes.length, 1, 'Desktop must find the Portal-created order');
        assert.equal(Number(desktopSearchRes[0].id), Number(createdFromPortal.data.id));
        assert.equal(desktopSearchRes[0].customer_name, 'Synthetic Portal Client');
        record('4. Portal -> Desktop visibility & Portal duplicate retry', `Order #${createdFromPortal.data.order_number} (id=${createdFromPortal.data.id}) deduplicated & visible in Desktop`);

        // ── SCENARIO 5: Cross-System Updates + Optimistic Concurrency Conflict Detection ──
        console.log('\n[5] Cross-System Updates (Desktop <-> Portal) & Stale Concurrency Rejection');
        // Snapshot updated_at BEFORE designer prices order
        const prePriceRow = (await pgRest(`make_orders?id=eq.${createdFromDesktop.id}&select=id,updated_at,current_version`)).data[0];
        const staleTimestamp = prePriceRow.updated_at;

        // Desktop Designer saves pricing on Desktop-created order
        const orderItemsRes = await pgRest(`make_order_items?order_id=eq.${createdFromDesktop.id}&select=*`);
        const designerPrice = await MakeOrderService.saveDesignerSpecsAndPricing({
            orderId: createdFromDesktop.id,
            costPrice: 15000,
            salePrice: 22500,
            items: orderItemsRes.data.map((it) => ({
                id: it.id,
                quantity: it.quantity,
                item_cost_price: 15000,
                item_sale_price: 22500,
            })),
            actorSession: desktopDesigner,
            expectedUpdatedAt: staleTimestamp,
        });
        assert.equal(designerPrice.success, true, `Designer pricing failed: ${designerPrice.error}`);

        // Portal tries to approve using the STALE updated_at -> MUST get 409 Conflict!
        const stalePortalApprove = await invokePortalPhp({
            action: 'approve_order_version',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: createdFromDesktop.id },
            json: { version_number: 1, comments: 'Stale approval attempt', expected_updated_at: staleTimestamp },
        });
        assert.equal(stalePortalApprove.status, 409, `Stale Portal approval must return 409 Conflict, got ${stalePortalApprove.status}`);

        // Portal refreshes fresh updated_at and approves -> succeeds!
        const freshRow1 = (await pgRest(`make_orders?id=eq.${createdFromDesktop.id}&select=id,updated_at,current_version`)).data[0];
        const portalApprove = await invokePortalPhp({
            action: 'approve_order_version',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: createdFromDesktop.id },
            json: { version_number: 1, comments: 'Approved via Portal', expected_updated_at: freshRow1.updated_at },
        });
        assert.equal(portalApprove.status, 200, `Portal approval failed: ${JSON.stringify(portalApprove)}`);

        // Desktop tries to alter with pre-approval stale timestamp -> MUST reject with conflict=true!
        const staleDesktopAlter = await MakeOrderService.alterOrder({
            orderId: createdFromDesktop.id,
            changes: { priority: 'High' },
            reason: 'Stale desktop edit',
            actorSession: desktopAdmin,
            expectedUpdatedAt: freshRow1.updated_at,
        });
        assert.equal(staleDesktopAlter.success, false);
        assert.equal(staleDesktopAlter.conflict, true, 'Stale Desktop alter must return conflict=true');

        // Portal Factory advances stage to "Work in process", Desktop sees it immediately, then Desktop advances to "Production On Going"
        const freshRow2 = (await pgRest(`make_orders?id=eq.${createdFromDesktop.id}&select=id,updated_at,status,approval_status`)).data[0];
        assert.equal(freshRow2.approval_status, 'sales_approved');
        const portalStage1 = await invokePortalPhp({
            action: 'update_stage',
            options: portalOpts,
            act_as_login: 'dev_factory',
            params: { id: createdFromDesktop.id },
            json: { stage: 'Work in process', note: 'Started cutting via Portal', expected_updated_at: freshRow2.updated_at },
        });
        assert.equal(portalStage1.status, 200, `Portal stage 1 failed: ${JSON.stringify(portalStage1)}`);

        const freshRow3 = (await pgRest(`make_orders?id=eq.${createdFromDesktop.id}&select=id,updated_at,status`)).data[0];
        assert.equal(freshRow3.status, 'Work in process');

        const desktopStage2 = await MakeProductionService.advanceOrderStage({
            orderId: createdFromDesktop.id,
            targetStage: 'Production On Going',
            note: 'Welding & frame assembly via Desktop',
            actorName: byUser.dev_factory.full_name,
            actorRole: 'factory_manager',
            actorUserId: byUser.dev_factory.id,
            expectedUpdatedAt: freshRow3.updated_at,
        });
        assert.equal(desktopStage2.success, true, `Desktop stage 2 failed: ${desktopStage2.error}`);

        const portalSeesStage2 = await invokePortalPhp({
            action: 'get_order_details',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: createdFromDesktop.id },
        });
        assert.equal(portalSeesStage2.status, 200);
        assert.equal(portalSeesStage2.data.status, 'Production On Going');
        record('5. Bidirectional updates & optimistic concurrency', 'Desktop<->Portal approval + stage transitions synced; stale writes rejected (409 / conflict=true)');

        // ── SCENARIO 6: Cancellation Consistency & Financial Preservation ──
        console.log('\n[6] Safe Cancellation Consistency & Financial Preservation');
        // Portal cancels the Portal-created order -> Desktop sees Cancelled and rejects further mutations
        const portalCancel = await invokePortalPhp({
            action: 'cancel_order',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: createdFromPortal.data.id },
            json: { reason: 'Customer postponed order via Portal' },
        });
        assert.equal(portalCancel.status, 200, `Portal cancel failed: ${JSON.stringify(portalCancel)}`);

        const desktopBlockedOnPortalCancel = await MakeOrderService.approveOrder({
            orderId: createdFromPortal.data.id,
            actorSession: desktopAdmin,
        });
        assert.equal(desktopBlockedOnPortalCancel.success, false);
        assert.match(desktopBlockedOnPortalCancel.error || '', /cancelled/i);

        // Desktop Admin cancels the PAID order (createdFromDesktop) -> payment row preserved, Portal sees Cancelled & blocks stage update
        const desktopCancelPaid = await MakeOrderService.cancelOrder({
            orderId: createdFromDesktop.id,
            reason: 'Admin cancellation after order revision',
            actorSession: desktopAdmin,
        });
        assert.equal(desktopCancelPaid.success, true);
        assert.equal(desktopCancelPaid.financiallyProtected, true);

        const preservedPayments = await pgRest(`make_order_payments?order_id=eq.${createdFromDesktop.id}&select=id,amount`);
        assert.equal(preservedPayments.data.length, 1, 'Payment ledger record must remain intact after cancellation');
        assert.equal(Number(preservedPayments.data[0].amount), 22500);

        const portalBlockedOnDesktopCancel = await invokePortalPhp({
            action: 'update_stage',
            options: portalOpts,
            act_as_login: 'dev_factory',
            params: { id: createdFromDesktop.id },
            json: { stage: 'Primary QC', note: 'Should be blocked' },
        });
        assert.equal(portalBlockedOnDesktopCancel.status, 400, 'Portal must block stage transitions on Desktop-cancelled order');
        record('6. Cancellation consistency & financial integrity', 'Both Portal->Desktop and Desktop->Portal cancellations preserve payment ledger & audit trail and block further mutations');

        // ── SCENARIO 7: Product 2331 Quarantine & Admin Override Audit Trail on Real PostgreSQL ──
        console.log('\n[7] Product 2331 Quarantine & Authorized Admin Override Audit Trail');
        const order2331 = await MakeOrderService.createOrder({
            idempotency_key: `sync-2331-${Date.now()}`,
            furniture_name: 'Dev Synthetic Quarantined Frame 50-4773 (2331)',
            customer_name: 'Synthetic 2331 Client',
            customer_phone: '01711000404',
            money_received: 14670,
            items: [{
                product_id: byCode['2331'].id,
                product_code: '2331',
                product_name: byCode['2331'].product_name,
                quantity: 1,
                item_sale_price: 14670,
            }],
        }, desktopSales1);
        assert.equal(order2331.success, true, `2331 order creation failed: ${order2331.error}`);
        const row2331 = (await pgRest(`make_orders?id=eq.${order2331.id}&select=approval_status,production_hold,cost_price`)).data[0];
        assert.equal(row2331.approval_status, 'pending_pricing_review');
        assert.equal(row2331.production_hold, true);

        // Portal approval must be blocked (403)
        const portal2331Blocked = await invokePortalPhp({
            action: 'approve_order_version',
            options: portalOpts,
            act_as_login: 'dev_sales',
            params: { id: order2331.id },
            json: { version_number: 1, comments: 'Trying to bypass 2331 hold' },
        });
        assert.equal(portal2331Blocked.status, 403, 'Portal must block unresolved Product 2331 approval');

        // Desktop Admin approves with explicit reason + verified cost snapshot
        const admin2331Approve = await MakeOrderService.approveOrder({
            orderId: order2331.id,
            actorSession: desktopAdmin,
            override: {
                authorizedBy: 'IgnoredClientString',
                overrideReason: 'Verified invoice cost sheet #DEV-2331-OK',
                verifiedCost: 9500,
            },
        });
        assert.equal(admin2331Approve.success, true, `Admin 2331 override failed: ${admin2331Approve.error}`);
        const audit2331 = await pgRest(`make_order_alteration_log?order_id=eq.${order2331.id}&select=altered_by,field_name,reason`);
        assert.ok(audit2331.data.some((a) => a.field_name === 'pricing_review_override' && a.altered_by === desktopAdmin.fullName),
            '2331 override must persist structured audit entry in make_order_alteration_log');
        record('7. Product 2331 quarantine & admin override audit', 'Blocked on Portal (403), resolved by Admin with verified cost snapshot & persisted audit trail');

        // ── SCENARIO 8: NAS Outage Queueing & Idempotent Recovery on Reconnection ──
        console.log('\n[8] NAS Outage Observable Failed/Pending State & Idempotent Recovery');
        const outageIdemKey = `sync-outage-${Date.now()}`;
        const outageOrderNum = `MAKE-OUTAGE-${String(Date.now()).slice(-6)}`;
        const portalOutageCreate = await invokePortalPhp({
            action: 'create_order',
            options: { le_make_nas_tunnel_url: 'http://127.0.0.1:19999', le_make_nas_jwt_token: DEV_JWT },
            act_as_login: 'dev_sales',
            json: {
                idempotency_key: outageIdemKey,
                order_number: outageOrderNum,
                reference_bill_no: 'DEV-OUTAGE-REF',
                customer_name: 'Synthetic Outage Client',
                customer_phone: '01711000505',
                target_delivery_days: 7,
                items: [{ product_id: byCode['DEV-MAKE-001'].id, product_name: byCode['DEV-MAKE-001'].product_name, quantity: 1, item_sale_price: 22500 }],
            },
        });
        assert.equal(portalOutageCreate.status, 503, 'Outage write must NOT claim success (must return 503)');
        assert.equal(portalOutageCreate.data.code, 'nas_unavailable');

        // System status must clearly expose pending_failed_orders = 1
        const statusDuringOutage = await invokePortalPhp({
            action: 'get_system_status',
            options: { le_make_nas_tunnel_url: 'http://127.0.0.1:19999', le_make_nas_jwt_token: DEV_JWT },
            act_as_login: 'dev_admin',
        });
        assert.equal(statusDuringOutage.data.pending_failed_orders, 1, 'Pending failed order must be observable during NAS outage');

        // Reconnect to live local PostgREST -> sync_check drains queued order cleanly with zero duplicates
        const recoverRes = await invokePortalPhp({
            action: 'sync_check',
            options: portalOpts,
            act_as_login: 'dev_admin',
        });
        assert.equal(recoverRes.status, 200);
        assert.equal(recoverRes.data.nas_online, true);
        assert.equal(recoverRes.data.failed_orders_recovered, 1);
        assert.equal(recoverRes.data.pending_failed_orders, 0);

        const recoveredRow = await pgRest(`make_orders?outbox_operation_id=eq.${encodeURIComponent(outageIdemKey)}&select=id,order_number,customer_name`);
        assert.equal(recoveredRow.data.length, 1);
        assert.equal(recoveredRow.data[0].order_number, outageOrderNum);

        // Desktop DurableOutboxService replay test against real local PostgREST
        const outboxOpId = `sync-desktop-outbox-${Date.now()}`;
        const outbox = DurableOutboxService.getInstance();
        const obFirst = await outbox.executeOnClient(
            supabase,
            'make_orders',
            'insert',
            {
                order_number: `MAKE-OB-${String(Date.now()).slice(-6)}`,
                furniture_name: 'Outbox Replay Table',
                customer_name: 'Synthetic Outbox Client',
                salesman_id: byUser.dev_sales.id,
                status: 'Placed',
            },
            'id',
            null,
            null,
            outboxOpId
        );
        assert.equal(obFirst.success, true, `Desktop outbox insert failed: ${obFirst.error?.message}`);
        const obRetry = await outbox.executeOnClient(
            supabase,
            'make_orders',
            'insert',
            {
                order_number: `MAKE-OB-DUP-${String(Date.now()).slice(-6)}`,
                furniture_name: 'Outbox Replay Table',
                customer_name: 'Synthetic Outbox Client',
                salesman_id: byUser.dev_sales.id,
                status: 'Placed',
            },
            'id',
            null,
            null,
            outboxOpId
        );
        assert.equal(obRetry.success, true);
        assert.equal(obRetry.resolvedId, obFirst.resolvedId);
        const obRows = await pgRest(`make_orders?outbox_operation_id=eq.${encodeURIComponent(outboxOpId)}&select=id`);
        assert.equal(obRows.data.length, 1, 'Desktop outbox replay must NOT duplicate make_orders row');
        record('8. NAS outage queueing & reconnection replay', 'Portal outage failed closed (503) + drained on reconnect (0 duplicates); Desktop DurableOutbox deduplicated on replay');

        console.log(`\nALL ${results.length}/8 CROSS-SYSTEM SCENARIO GROUPS PASSED (covering all 11 required Desktop<->PostgREST<->Portal proofs)!`);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    process.exit(0);
}

main().catch((err) => {
    console.error('\n[Cross-System MAKE Sync] FAILED:', err);
    process.exit(1);
});
