import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    authClient,
    getAuthClient,
    supabase,
    nasClient,
    supabaseClient,
    reinitSupabaseClients,
    inspectJwtIssuerSafely,
    failoverEngine
} from '../../electron/supabase';
import { _setSafeStorageForTesting, _setCustomUserDataPathForTesting } from '../../electron/secure-storage';
import { SessionManager } from '../../electron/session-manager';
const TEST_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_SUPABASE_ANON_KEY = 'local-development-key';
const mockNasJwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const mockNasJwtPayload = Buffer.from(JSON.stringify({
    role: 'nas_authenticated',
    iat: Math.floor(Date.now() / 1000) - 60,
    exp: Math.floor(Date.now() / 1000) + 3600
})).toString('base64url');
const mockNasJwt = `${mockNasJwtHeader}.${mockNasJwtPayload}.test_nas_sig`;

describe('Auth & Database Transport Separation Suite (Tests A - I)', () => {
    // Generate a valid mock Supabase Auth JWT token for tests
    const mockJwtHeader = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const mockJwtPayload = Buffer.from(JSON.stringify({
        iss: 'https://ildkkgjrolcjijwfokek.supabase.co/auth/v1',
        sub: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        aud: 'authenticated',
        role: 'authenticated',
        email: 'ashraf@lesoft.local',
        exp: Math.floor(Date.now() / 1000) + 3600
    })).toString('base64url');
    const mockSignature = Buffer.from('mockSignatureValidToken1234567890').toString('base64url');
    const mockAccessToken = `${mockJwtHeader}.${mockJwtPayload}.${mockSignature}`;
    const mockRefreshToken = 'mock_refresh_token_abcdef123456';

    const validSupabaseSession = {
        access_token: mockAccessToken,
        refresh_token: mockRefreshToken,
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
        user: {
            id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
            app_metadata: {},
            user_metadata: { role: 'admin', full_name: 'Ashraf Admin' },
            aud: 'authenticated',
            created_at: new Date().toISOString()
        }
    };

    let testUserDir = '';
    let testCfgPath = '';

    beforeEach(() => {
        testUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-auth-sep-'));
        testCfgPath = path.join(testUserDir, 'supabase-config.json');
        _setCustomUserDataPathForTesting(testUserDir);
        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (str: string) => Buffer.from(`SEP:${str}`, 'utf8'),
            decryptString: (buf: Buffer) => {
                const s = buf.toString('utf8');
                if (!s.startsWith('SEP:')) throw new Error('Ciphertext does not appear to be encrypted.');
                return s.slice(4);
            }
        });
        fs.mkdirSync(path.dirname(testCfgPath), { recursive: true });
        fs.writeFileSync(testCfgPath, JSON.stringify({
            url: TEST_SUPABASE_URL,
            anonKey: TEST_SUPABASE_ANON_KEY,
            nasUrl: 'http://127.0.0.1:3001',
            nasLocalUrl: 'http://127.0.0.1:3001',
            nasAnonKey: TEST_SUPABASE_ANON_KEY,
            nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`SEP:${mockNasJwt}`, 'utf8').toString('base64')}`,
        }), 'utf8');
        reinitSupabaseClients();
        SessionManager.clearSession();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        _setSafeStorageForTesting(null);
        _setCustomUserDataPathForTesting(null);
        try { if (testUserDir && fs.existsSync(testUserDir)) fs.rmSync(testUserDir, { recursive: true, force: true }); } catch {}
        SessionManager.clearSession();
    });

    it('Test A: getAuthClient() throws fail-closed and supabase.auth never calls network', async () => {
        expect(() => getAuthClient()).toThrow(/decommissioned/i);
        const contactedUrls: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            contactedUrls.push(typeof input === 'string' ? input : input.toString());
            return new Response('{}', { status: 200 });
        });

        const { error } = await supabase.auth.getSession();
        expect(error).toBeDefined();
        expect(contactedUrls.some(u => u.includes('/auth/v1/'))).toBe(false);
    });

    it('Test B: supabase.auth.signInWithPassword fails closed without contacting NAS or Supabase Auth', async () => {
        const contactedUrls: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            contactedUrls.push(typeof input === 'string' ? input : input.toString());
            return new Response('{}', { status: 200 });
        });

        const { data, error } = await supabase.auth.signInWithPassword({ email: 'a@b.com', password: 'secret' });
        expect(data.session).toBeNull();
        expect(error).toBeDefined();
        expect(contactedUrls).toHaveLength(0);
    });

    it('Test C: MAKE database GET uses DatabaseFailoverEngine/NAS primary when available', async () => {
        const activeClient = failoverEngine.getActiveClient();
        expect(activeClient).toBeDefined();

        const contactedEndpoints: string[] = [];
        (failoverEngine as any).activeTarget = 'nas';
        (failoverEngine as any).circuitState = 'healthy';
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            contactedEndpoints.push(urlStr);

            if (urlStr.includes('/make_products') || urlStr.includes('/products')) {
                return new Response(JSON.stringify([{ id: 101, model_code: 'TEST-DESK-01' }]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            return new Response('[]', { status: 200 });
        });

        // Trigger query via the proxy
        const res = await supabase.from('make_products').select('*');
        expect(res.error).toBeNull();
        expect(res.data).toBeDefined();

        // Database queries go through DatabaseFailoverEngine
        expect(contactedEndpoints.length).toBeGreaterThan(0);
    });

    it('Test D: NAS database unavailable -> query fails closed without contacting Supabase while operator session stays intact', async () => {
        SessionManager.setSession({
            id: 42,
            username: 'designer_ashraf',
            role: 'designer',
            permissions: { 'make:catalog:view': true }
        });

        const contactedUrls: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            contactedUrls.push(urlStr);
            if (urlStr.includes(':3001')) {
                throw new Error('connect ECONNREFUSED 100.88.85.6:3001');
            }
            return new Response('Should not be called', { status: 500 });
        });

        (failoverEngine as any).circuitState = 'degraded';
        (failoverEngine as any).cooldownUntil = Date.now() + 60000;

        const res = await supabase.from('make_products').select('*');

        expect(res.error).toBeDefined();
        expect(contactedUrls.some(u => u.includes('supabase.co') || u.includes('/functions/v1/'))).toBe(false);
        expect(SessionManager.getSession()?.username).toBe('designer_ashraf');
    });

    it('Test E: NAS returns 401 -> classified as database authorization failure & never falls back to Supabase or clears session', async () => {
        SessionManager.setSession({
            id: 99,
            username: 'sales_user',
            role: 'salesperson',
            permissions: {}
        });

        const unauthorizedQuery = { select: vi.fn().mockResolvedValue({ data: null, error: { code: 'PGRST301', status: 401, message: 'JWSInvalidSignature' } }) };
        const gatewayQuery = { select: vi.fn() };
        const testNasClient = { from: vi.fn(() => unauthorizedQuery) } as any;
        failoverEngine.registerClients({ nas: testNasClient, supabase: null, supabaseAdmin: null, makeGateway: { from: vi.fn(() => gatewayQuery) } as any });
        (failoverEngine as any).activeTarget = 'nas';
        (failoverEngine as any).circuitState = 'healthy';

        const result = await failoverEngine.executeRead(
            async client => await client.from('make_products').select('*'),
            'nas-authorization-fail-closed',
            { useServiceRoleForCloudFallback: true }
        );

        expect(result.error).toBeDefined();
        expect(gatewayQuery.select).not.toHaveBeenCalled();
        expect(failoverEngine.getStatus().nasAuthorizationError).toContain('JWSInvalidSignature');
        expect(SessionManager.getSession()?.username).toBe('sales_user');
    });

    it('Test F: NAS query succeeds independently even when legacy Supabase auth endpoints are blocked', async () => {
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            if (urlStr.includes('/make_products')) {
                return new Response(JSON.stringify([{ id: 1, name: 'NAS OK' }]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            return new Response('Not found', { status: 404 });
        });

        expect(() => getAuthClient()).toThrow(/decommissioned/i);
        (failoverEngine as any).activeTarget = 'nas';
        (failoverEngine as any).circuitState = 'healthy';
        const { data: dbData, error: dbErr } = await supabase.from('make_products').select('*');
        expect(dbErr).toBeNull();
        expect(dbData).toBeDefined();
    });

    it('Test G: Session lifecycle never contacts Supabase Auth /auth/v1/token', async () => {
        const contactedUrls: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            contactedUrls.push(typeof input === 'string' ? input : input.toString());
            return new Response('{}', { status: 200 });
        });

        expect(() => getAuthClient()).toThrow();
        await supabase.auth.signOut();
        expect(contactedUrls.some(u => u.includes('/auth/v1/'))).toBe(false);
    });

    it('Test H: Application restart: TrueNAS reinitialization restores SessionManager & MAKE queries without Supabase', async () => {
        reinitSupabaseClients();

        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            if (urlStr.includes(':3001/make_products') || urlStr.includes('/make_products')) {
                return new Response(JSON.stringify([
                    { id: 1, name: 'Executive Desk', code: 'ED-01' }
                ]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            return new Response('[]', { status: 200 });
        });

        (failoverEngine as any).activeTarget = 'nas';
        (failoverEngine as any).circuitState = 'healthy';
        (failoverEngine as any).cooldownUntil = 0;

        SessionManager.setSession({
            id: 1,
            username: 'ashraf',
            role: 'superadmin'
        });

        const { data: products, error: dbError } = await supabase.from('make_products').select('*');
        expect(dbError).toBeNull();
        expect(products?.length).toBeGreaterThan(0);
        expect(SessionManager.getSession()?.username).toBe('ashraf');
    });

    it('Test I: Ensure no auth request is passed to nasFetch & inspectJwtIssuerSafely extracts safe issuer', async () => {
        // Verify inspectJwtIssuerSafely
        const safeIssuer = inspectJwtIssuerSafely(`Bearer ${mockAccessToken}`);
        expect(safeIssuer.present).toBe(true);
        expect(safeIssuer.issuer).toBe('https://ildkkgjrolcjijwfokek.supabase.co/auth/v1');

        const noAuth = inspectJwtIssuerSafely(undefined);
        expect(noAuth.present).toBe(false);
        expect(noAuth.issuer).toBe('none');

        // nasClient is strictly database-only: calling auth.getSession() is blocked by SupabaseClient
        if (nasClient) {
            expect(() => (nasClient as any).auth.getSession()).toThrow(/accessToken option/);
        }
    });

    it('Test J: NAS PostgREST query NEVER uses Supabase Cloud user JWT or anon-key fallback', async () => {
        reinitSupabaseClients();

        let capturedNasHeaders: Headers | null = null;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();

            if (urlStr.includes(':3001/make_products')) {
                capturedNasHeaders = new Headers(init?.headers);
                return new Response(JSON.stringify([{ id: 101, name: 'Executive Chair' }]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }

            return new Response('[]', { status: 200 });
        });

        expect(nasClient).toBeDefined();
        const res = await nasClient!.from('make_products').select('id, name');
        expect(res.error).toBeNull();
        expect(res.data).toBeDefined();

        expect(capturedNasHeaders).not.toBeNull();
        const authHeader = capturedNasHeaders!.get('Authorization');
        expect(authHeader).toBe(`Bearer ${mockNasJwt}`);
        expect(authHeader).not.toBe(`Bearer ${mockAccessToken}`);
        expect(authHeader).not.toBe(`Bearer ${TEST_SUPABASE_ANON_KEY}`);

        const apiKeyHeader = capturedNasHeaders!.get('apikey');
        expect(apiKeyHeader).toBe(TEST_SUPABASE_ANON_KEY);
    });

    it('Test K: verifyAndRecoverNas succeeds and sends NAS database credential even with active user session', async () => {
        reinitSupabaseClients();
        SessionManager.setSession({ id: 1, username: 'ashraf', role: 'superadmin' });

        let capturedProbeAuth: string | null = null;
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();

            if (urlStr.includes(':3001/make_products')) {
                const h = new Headers(init?.headers);
                capturedProbeAuth = h.get('Authorization');
                return new Response(JSON.stringify([{ id: 1 }]), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }

            return new Response('[]', { status: 200 });
        });

        const recovered = await failoverEngine.verifyAndRecoverNas();
        expect(recovered).toBe(true);
        expect(capturedProbeAuth).toBe(`Bearer ${mockNasJwt}`);
        expect(capturedProbeAuth).not.toBe(`Bearer ${TEST_SUPABASE_ANON_KEY}`);
        expect(capturedProbeAuth).not.toBe(`Bearer ${mockAccessToken}`);
    });
});
