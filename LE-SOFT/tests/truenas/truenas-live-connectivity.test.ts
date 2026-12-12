import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { _setSafeStorageForTesting } from '../../electron/secure-storage';

/**
 * Deterministic TrueNAS configuration & failover engine verification using
 * a controlled temporary APPDATA fixture and loopback PostgREST server.
 * Genuine live TrueNAS verification is isolated in `truenas-connectivity.live.test.ts` (`npm run test:live:truenas`).
 */
describe('TrueNAS Fixture Configuration & Failover Engine Verification', () => {
    let tempRootDir = '';
    let tempUserDataDir = '';
    let cfgPath = '';
    let server: http.Server;
    let loopbackUrl = '';
    let prevAppData: string | undefined;
    let supaModule: typeof import('../../electron/supabase');

    const fixtureProducts = [
        { id: 114, product_code: '1100', product_name: 'Table Frame 50-4773' },
        { id: 109, product_code: '2331', product_name: 'Table Frame 50-4773' },
    ];
    const fixtureCategories = [
        { id: 10, name: '2 Person Workstation' },
        { id: 29, name: 'Executive Desk' },
    ];
    const fixtureSizes = [
        { id: 23, size_label: '1150 x 1150 x 725 mm', length: 1150, width: 1150, height: 725 },
    ];

    beforeAll(async () => {
        prevAppData = process.env.APPDATA;
        tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-truenas-fixture-'));
        tempUserDataDir = path.join(tempRootDir, 'le-soft');
        fs.mkdirSync(tempUserDataDir, { recursive: true });
        process.env.APPDATA = tempRootDir;

        if (app && (app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation((name: string) => {
                if (name === 'userData') return tempUserDataDir;
                return tempRootDir;
            });
        }

        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (str: string) => Buffer.from(str, 'utf8'),
            decryptString: (buf: Buffer) => buf.toString('utf8')
        });

        const loopbackJwt = [
            Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
            Buffer.from(JSON.stringify({
                role: 'nas_authenticated',
                iat: Math.floor(Date.now() / 1000) - 60,
                exp: Math.floor(Date.now() / 1000) + 3600,
            })).toString('base64url'),
            'loopback_test_signature',
        ].join('.');

        server = http.createServer((req, res) => {
            const urlPath = (req.url || '').split('?')[0];
            if (req.method !== 'HEAD' && req.headers.authorization !== `Bearer ${loopbackJwt}`) {
                res.statusCode = 401;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ message: 'Unauthorized: missing expected NAS JWT' }));
                return;
            }
            res.setHeader('Content-Type', 'application/json');

            if (req.method === 'HEAD') {
                res.statusCode = 200;
                res.end();
                return;
            }
            if (urlPath.endsWith('/make_products')) {
                res.statusCode = 200;
                res.end(JSON.stringify(fixtureProducts));
                return;
            }
            if (urlPath.endsWith('/make_product_categories')) {
                res.statusCode = 200;
                res.end(JSON.stringify(fixtureCategories));
                return;
            }
            if (urlPath.endsWith('/make_product_sizes')) {
                res.statusCode = 200;
                res.end(JSON.stringify(fixtureSizes));
                return;
            }
            res.statusCode = 200;
            res.end(JSON.stringify([]));
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address() as { port: number };
        loopbackUrl = `http://127.0.0.1:${addr.port}`;

        // Bind and immediately close a disposable port so nasLocalUrl cleanly returns ECONNREFUSED
        const closedServer = http.createServer();
        await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
        const closedPort = (closedServer.address() as { port: number }).port;
        await new Promise<void>((resolve) => closedServer.close(() => resolve()));

        cfgPath = path.join(tempUserDataDir, 'supabase-config.json');
        fs.writeFileSync(
            cfgPath,
            JSON.stringify({
                url: loopbackUrl,
                anonKey: 'fixture-supabase-anon-key',
                nasUrl: loopbackUrl,
                nasAnonKey: 'fixture-nas-anon-key',
                nasJwtToken: `enc:v1:safeStorage:${Buffer.from(loopbackJwt, 'utf8').toString('base64')}`,
                nasLocalUrl: `http://127.0.0.1:${closedPort}`,
                nasStorageUrl: loopbackUrl,
                nasLocalStorageUrl: loopbackUrl
            }, null, 2),
            'utf8'
        );

        supaModule = await import('../../electron/supabase');
        await supaModule.dbReadyPromise;
    });

    afterAll(async () => {
        if (supaModule?.failoverEngine) {
            supaModule.failoverEngine.stopBackgroundMonitoring();
        }
        if (server) {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        if (prevAppData === undefined) {
            delete process.env.APPDATA;
        } else {
            process.env.APPDATA = prevAppData;
        }
        if (app && (app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation(() => process.env.APPDATA || process.cwd());
        }
        if (tempRootDir && fs.existsSync(tempRootDir)) {
            fs.rmSync(tempRootDir, { recursive: true, force: true });
        }
    });

    it('loads controlled TrueNAS config fixture, recovers via DatabaseFailoverEngine, and queries MAKE tables', async () => {
        expect(fs.existsSync(cfgPath)).toBe(true);
        const loaded = supaModule.loadConfig();
        expect(loaded.nasUrl).toBe(loopbackUrl);

        supaModule.reinitSupabaseClients();

        const startupOk = await supaModule.dbReadyPromise;
        expect(startupOk).toBe(true);

        const recovered = await supaModule.failoverEngine.verifyAndRecoverNas();
        expect(recovered).toBe(true);

        const status = supaModule.failoverEngine.getStatus();
        expect(status.circuitState).toBe('healthy');
        expect(status.activeTarget).toBe('nas');
        expect(status.connectionTier).toBe('nas_public');
        expect(status.isNasReachable).toBe(true);
        expect(status.activeNasUrl).toBe(loopbackUrl);

        const productsRes = await supaModule.supabase.from('make_products').select('id, product_code, product_name').limit(5);
        expect(productsRes.error).toBeNull();
        expect(productsRes.data).toHaveLength(2);
        expect(productsRes.data?.[0].product_code).toBe('1100');

        const categoriesRes = await supaModule.supabase.from('make_product_categories').select('id, name').order('id', { ascending: true });
        expect(categoriesRes.error).toBeNull();
        expect(categoriesRes.data).toHaveLength(2);

        const sizesRes = await supaModule.supabase.from('make_product_sizes').select('id, size_label, length, width, height').limit(5);
        expect(sizesRes.error).toBeNull();
        expect(sizesRes.data).toHaveLength(1);
    }, 15000);
});
