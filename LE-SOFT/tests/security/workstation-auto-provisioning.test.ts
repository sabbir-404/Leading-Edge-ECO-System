import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
    PRODUCTION_TRUENAS_ENDPOINTS,
    resolveEnrollmentServiceCandidates,
} from '../../electron/config/production-endpoints';
import {
    ensureWorkstationDeviceIdentity,
    probeWorkstationEnrollmentStatus,
    enrollWorkstationOnLogin,
    trySilentRefreshWorkstationJwt,
    initializeWorkstationProvisioning,
    clearWorkstationEnrollment,
} from '../../electron/services/auth/WorkstationEnrollmentService';
import {
    _setCustomUserDataPathForTesting,
    _setSafeStorageForTesting,
} from '../../electron/secure-storage';
import {
    loadConfig,
    saveSupabaseConfig,
    validateNasJwtClaims,
    getCanonicalConfigPath,
} from '../../electron/supabase';
import { getMachineId } from '../../electron/license-manager';

const { generateLicenseKey } = require('../../tools/generate-license.cjs');

describe('Automatic TrueNAS Workstation Provisioning & Zero-Manual-JWT Lifecycle', () => {
    let tempDir: string;
    const savedEnvEnrollmentUrl = process.env.LE_WORKSTATION_ENROLLMENT_URL;
    const savedEnvJwt = process.env.LE_LOCAL_DEV_NAS_JWT;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-auto-prov-'));
        _setCustomUserDataPathForTesting(tempDir);
        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (plainText: string) => Buffer.from(`SAFESTORE:${plainText}`, 'utf8'),
            decryptString: (buf: Buffer) => {
                const text = buf.toString('utf8');
                if (!text.startsWith('SAFESTORE:')) throw new Error('SafeStorage decryption failed');
                return text.slice('SAFESTORE:'.length);
            },
        });
        delete process.env.LE_WORKSTATION_ENROLLMENT_URL;
        delete process.env.LE_LOCAL_DEV_NAS_JWT;
    });

    afterEach(() => {
        if (savedEnvEnrollmentUrl !== undefined) process.env.LE_WORKSTATION_ENROLLMENT_URL = savedEnvEnrollmentUrl;
        else delete process.env.LE_WORKSTATION_ENROLLMENT_URL;
        if (savedEnvJwt !== undefined) process.env.LE_LOCAL_DEV_NAS_JWT = savedEnvJwt;
        else delete process.env.LE_LOCAL_DEV_NAS_JWT;
        _setSafeStorageForTesting(null);
        _setCustomUserDataPathForTesting(null);
        fs.rmSync(tempDir, { recursive: true, force: true });
        vi.restoreAllMocks();
    });

    it('1. Built-in production manifest preconfigures TrueNAS URLs without secrets and isolates non-production runtimes', () => {
        expect(PRODUCTION_TRUENAS_ENDPOINTS.dbTunnelUrl).toBe('https://db.lenas.me');
        expect(PRODUCTION_TRUENAS_ENDPOINTS.storageTunnelUrl).toBe('https://storage.lenas.me');
        expect(PRODUCTION_TRUENAS_ENDPOINTS.dbDirectUrl).toBe('http://100.88.85.6:3001');
        expect(PRODUCTION_TRUENAS_ENDPOINTS.enrollmentDirectUrl).toBe('http://100.88.85.6:8085');

        // In Vitest (testing environment), production TrueNAS hosts are strictly excluded
        const testCandidates = resolveEnrollmentServiceCandidates({});
        expect(testCandidates).toEqual([]);

        // Loopback test override IS permitted
        process.env.LE_WORKSTATION_ENROLLMENT_URL = 'http://127.0.0.1:18085';
        expect(resolveEnrollmentServiceCandidates({})).toEqual(['http://127.0.0.1:18085']);

        // Production host override is strictly refused in non-production runtime
        process.env.LE_WORKSTATION_ENROLLMENT_URL = 'http://100.88.85.6:8085';
        expect(resolveEnrollmentServiceCandidates({})).toEqual([]);
    });

    it('2. Generates hardware-local Ed25519 device identity sealed inside OS safeStorage (zero plaintext private key)', () => {
        const id1 = ensureWorkstationDeviceIdentity();
        expect(id1.devicePublicKeyPem).toContain('BEGIN PUBLIC KEY');
        expect(id1.devicePublicKeyPem).not.toContain('PRIVATE KEY');

        const enrollmentFile = path.join(tempDir, 'workstation-enrollment.json');
        const rawDisk = fs.readFileSync(enrollmentFile, 'utf8');
        expect(rawDisk).not.toContain('BEGIN PRIVATE KEY');
        expect(rawDisk).toContain('enc:v1:safeStorage:');

        // Reloading reuses the same stable device identity
        const id2 = ensureWorkstationDeviceIdentity();
        expect(id2.installationId).toBe(id1.installationId);
        expect(id2.devicePublicKeyPem).toBe(id1.devicePublicKeyPem);
    });

    it('3. Full clean-install lifecycle: auto-enrollment -> safeStorage persistence -> restart -> silent Ed25519 refresh -> revocation -> upgrade preservation', async () => {
        // Generate ephemeral signing keypair + local machine license for isolated test
        const licPair = crypto.generateKeyPairSync('ed25519', {
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        });
        const machineId = getMachineId();
        const machineLicense = generateLicenseKey(machineId, licPair.privateKey);
        const jwtSecret = 'test-only-workstation-enrollment-jwt-secret-32bytes-2026';

        // Mock license.json inside isolated tempDir via license-manager path
        // Note: license-manager uses app.getPath('userData') when Electron app exists, or fallback.
        // Mock isLicensed directly for deterministic isolated testing.
        const licenseMgr = await import('../../electron/license-manager');
        vi.spyOn(licenseMgr, 'isLicensed').mockReturnValue({
            valid: true,
            machineId,
            key: machineLicense,
            version: 2,
        });

        const mintTestJwt = (jti: string, ttlSeconds: number) => {
            const nowSec = Math.floor(Date.now() / 1000);
            const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
            const p = Buffer.from(JSON.stringify({
                role: 'nas_authenticated',
                sub: `ws:${machineId}:test`,
                jti,
                iss: 'lesoft-nas-auth',
                aud: 'lesoft-postgrest-storage',
                iat: nowSec,
                nbf: nowSec - 10,
                exp: nowSec + ttlSeconds,
            })).toString('base64url');
            const s = crypto.createHmac('sha256', jwtSecret).update(`${h}.${p}`).digest('base64url');
            return `${h}.${p}.${s}`;
        };

        // In-memory mock enrollment server mirroring nas-connection-service.js contract
        let activeRefreshToken = '';
        let previousRefreshToken = '';
        let storedPubKey = '';
        let isRevoked = false;
        let issuedCount = 0;

        const server = http.createServer(async (req, res) => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(Buffer.from(chunk));
            const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};

            if (req.method === 'GET' && req.url === '/api/workstation/status') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ enrollmentEnabled: true, protocolVersion: 1, jwtTtlSeconds: 43200 }));
                return;
            }

            if (req.method === 'POST' && req.url === '/api/workstation/login-enroll') {
                if (body.password !== 'RealSuperadminPass#2026') {
                    res.writeHead(403, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ authenticated: false, error_code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' }));
                    return;
                }
                if (body.machineId !== machineId || !String(body.licenseKey || '').startsWith('LE2.')) {
                    res.writeHead(403, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ authenticated: false, error_code: 'INVALID_LICENSE', message: 'Invalid license.' }));
                    return;
                }
                storedPubKey = body.devicePublicKeyPem;
                activeRefreshToken = `ref-${++issuedCount}-${crypto.randomBytes(24).toString('hex')}`;
                previousRefreshToken = '';
                const jwt = mintTestJwt(`jti-${issuedCount}`, 12 * 3600);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    authenticated: true,
                    session_token: 'a'.repeat(64),
                    expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
                    enrollment_id: 42,
                    user: { id: 9, username: 'sabbirsuperadmin', full_name: 'Sabbir Superadmin', role: 'superadmin', is_active: 1 },
                    workstation_jwt: jwt,
                    workstation_jwt_expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
                    refresh_token: activeRefreshToken,
                    refresh_expires_at: new Date(Date.now() + 14 * 86400 * 1000).toISOString(),
                }));
                return;
            }

            if (req.method === 'POST' && req.url === '/api/workstation/refresh') {
                if (isRevoked) {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ refreshed: false, error_code: 'WORKSTATION_REVOKED', message: 'Workstation revoked.' }));
                    return;
                }
                // Verify Ed25519 proof-of-possession signature
                const msg = Buffer.from(`${body.installationId}|${body.machineId}|${body.timestamp}|${body.nonce}`, 'utf8');
                const sig = Buffer.from(body.signature, 'base64url');
                const sigValid = crypto.verify(null, msg, storedPubKey, sig);
                if (!sigValid) {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ refreshed: false, error_code: 'INVALID_DEVICE_SIGNATURE' }));
                    return;
                }
                if (body.refreshToken === previousRefreshToken && previousRefreshToken) {
                    isRevoked = true;
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ refreshed: false, error_code: 'WORKSTATION_REVOKED' }));
                    return;
                }
                if (body.refreshToken !== activeRefreshToken) {
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ refreshed: false, error_code: 'INVALID_REFRESH_TOKEN' }));
                    return;
                }
                previousRefreshToken = activeRefreshToken;
                activeRefreshToken = `ref-${++issuedCount}-${crypto.randomBytes(24).toString('hex')}`;
                const nextJwt = mintTestJwt(`jti-${issuedCount}`, 12 * 3600);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    refreshed: true,
                    workstation_jwt: nextJwt,
                    workstation_jwt_expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
                    refresh_token: activeRefreshToken,
                    refresh_expires_at: new Date(Date.now() + 14 * 86400 * 1000).toISOString(),
                }));
                return;
            }

            res.writeHead(404);
            res.end();
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const port = (server.address() as any).port;
        process.env.LE_WORKSTATION_ENROLLMENT_URL = `http://127.0.0.1:${port}`;

        try {
            // A. Clean install: probe detects automatic enrollment ready
            const status = await probeWorkstationEnrollmentStatus();
            expect(status.enrollmentServiceReachable).toBe(true);
            expect(status.enrollmentEnabled).toBe(true);
            expect(status.hasStoredEnrollment).toBe(false);

            // B. Wrong password rejected without enrolling or saving JWT
            const badLogin = await enrollWorkstationOnLogin({ username: 'sabbirsuperadmin', password: 'WrongPassword!' });
            expect(badLogin.attempted).toBe(true);
            expect(badLogin.authenticated).toBe(false);
            expect(badLogin.errorCode).toBe('INVALID_CREDENTIALS');
            expect(loadConfig().nasJwtToken).toBe('');

            // C. Valid login auto-enrolls workstation & stores JWT encrypted in safeStorage
            const okLogin = await enrollWorkstationOnLogin({ username: 'sabbirsuperadmin', password: 'RealSuperadminPass#2026' });
            expect(okLogin.authenticated).toBe(true);
            expect(okLogin.user?.role).toBe('superadmin');
            expect(okLogin.enrollmentId).toBe(42);

            const savedCfgRaw = fs.readFileSync(getCanonicalConfigPath(), 'utf8');
            expect(savedCfgRaw).toContain('enc:v1:safeStorage:');
            const loadedCfg = loadConfig();
            expect(validateNasJwtClaims(loadedCfg.nasJwtToken || '').status).toBe('valid');
            const firstJwt = loadedCfg.nasJwtToken;

            // D. Restart / upgrade initialization preserves existing valid JWT without overwriting
            const initPreserved = await initializeWorkstationProvisioning();
            expect(initPreserved.refreshedJwt).toBe(false);
            expect(initPreserved.jwtStatus).toBe('valid');
            expect(loadConfig().nasJwtToken).toBe(firstJwt);

            // E. Silent Ed25519 proof-of-possession refresh rotates JWT & refresh token seamlessly
            const refresh1 = await trySilentRefreshWorkstationJwt();
            expect(refresh1.refreshed).toBe(true);
            const secondJwt = loadConfig().nasJwtToken;
            expect(secondJwt).not.toBe(firstJwt);
            expect(validateNasJwtClaims(secondJwt || '').status).toBe('valid');

            // F. Revocation clears local enrollment and NAS JWT fail-closed
            isRevoked = true;
            const refreshRevoked = await trySilentRefreshWorkstationJwt();
            expect(refreshRevoked.refreshed).toBe(false);
            expect(refreshRevoked.revoked).toBe(true);
            expect(loadConfig().nasJwtToken).toBe('');
            expect(fs.existsSync(path.join(tempDir, 'workstation-enrollment.json'))).toBe(false);

            // G. Existing manual installation preservation (no enrollment record, valid manual JWT)
            const manualJwt = mintTestJwt('manual-admin-jwt', 24 * 3600);
            saveSupabaseConfig({ nasJwtToken: manualJwt });
            const upgradeCheck = await initializeWorkstationProvisioning();
            expect(upgradeCheck.refreshedJwt).toBe(false);
            expect(upgradeCheck.jwtStatus).toBe('valid');
            expect(loadConfig().nasJwtToken).toBe(manualJwt);
            clearWorkstationEnrollment();
        } finally {
            server.close();
        }
    });

    it('4. Verifies Windows NSIS and macOS installer configurations preserve credentials on upgrade without bundling secrets', () => {
        const repoRoot = path.resolve(__dirname, '../..');
        const nsh = fs.readFileSync(path.join(repoRoot, 'build', 'uninstall.nsh'), 'utf8');
        expect(nsh).toContain('${ifNot} ${isUpdated}');
        expect(nsh).not.toMatch(/RMDir\s+\/r\s+["']\$APPDATA\\(?:LESOFT|le-soft)/i);

        const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
        expect(pkg.build?.win?.target).toBe('nsis');
        expect(pkg.build?.nsis?.include).toBe('build/uninstall.nsh');
        expect(pkg.build?.mac?.target).toEqual(expect.arrayContaining(['dmg', 'zip']));
        expect(pkg.build?.files).not.toContain('.env*');
        expect(pkg.build?.files).not.toContain('supabase-config.json');
        expect(pkg.build?.files).toEqual(expect.arrayContaining(['!**/*.local', '!**/.env*', '!**/*.pem']));

        // Confirm Migration 010 SQL + rollback exist and keep web_anon revoked
        const mig010 = fs.readFileSync(
            path.join(repoRoot, 'database', 'postgresql', 'migrations', '010_workstation_enrollment_and_device_tokens.sql'),
            'utf8'
        );
        expect(mig010).toContain('le_portal_private.workstation_enrollments');
        expect(mig010).toContain('public.erp_enroll_workstation');
        expect(mig010).toContain('public.erp_refresh_workstation_enrollment');
        expect(mig010).toContain('public.erp_revoke_workstation_enrollment');
        expect(mig010).toContain('REFRESH_TOKEN_REPLAY_DETECTED');
        expect(mig010).toContain('REVOKE ALL ON TABLE le_portal_private.workstation_enrollments FROM PUBLIC');
    });
});
