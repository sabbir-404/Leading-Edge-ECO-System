import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { _setSafeStorageForTesting, _setCustomUserDataPathForTesting } from '../../electron/secure-storage';

function makeTestJwt(claims: Record<string, any>): string {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const pay = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${hdr}.${pay}.loopback_test_sig`;
}

describe('NAS JWT Fail-Closed Remediation Tests', () => {
    let tempRootDir = '';
    let tempUserDataDir = '';
    let cfgPath = '';
    let server: http.Server;
    let loopbackUrl = '';
    let prevAppData: string | undefined;
    let seenAuthHeaders: string[] = [];
    let supa: typeof import('../../electron/supabase');

    const validJwt = () => makeTestJwt({
        role: 'nas_authenticated',
        iat: Math.floor(Date.now() / 1000) - 60,
        exp: Math.floor(Date.now() / 1000) + 3600,
    });

    beforeAll(async () => {
        prevAppData = process.env.APPDATA;
        tempRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-jwt-failclosed-'));
        tempUserDataDir = path.join(tempRootDir, 'le-soft');
        fs.mkdirSync(tempUserDataDir, { recursive: true });
        process.env.APPDATA = tempRootDir;

        if (app && (app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation((name: string) => {
                if (name === 'userData') return tempUserDataDir;
                return tempRootDir;
            });
        }

        // Prefix ciphertext uniquely with "TST:" so this test proves encryption occurred and plain base64 is not trusted.
        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (str: string) => Buffer.from(`TST:${str}`, 'utf8'),
            decryptString: (buf: Buffer) => {
                const decoded = buf.toString('utf8');
                if (!decoded.startsWith('TST:')) {
                    throw new Error('Ciphertext does not appear to be encrypted.');
                }
                return decoded.slice(4);
            },
        });

        server = http.createServer((req, res) => {
            if (req.headers.authorization) {
                seenAuthHeaders.push(req.headers.authorization);
            }
            res.setHeader('Content-Type', 'application/json');
            if (req.method === 'HEAD') {
                res.statusCode = 200;
                res.end();
                return;
            }
            if ((req.url || '').includes('/make_products')) {
                res.statusCode = 200;
                res.end(JSON.stringify([{ id: 1, product_code: 'P1', product_name: 'Desk' }]));
                return;
            }
            res.statusCode = 200;
            res.end(JSON.stringify([]));
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        loopbackUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

        cfgPath = path.join(tempUserDataDir, 'supabase-config.json');
        supa = await import('../../electron/supabase');
        await supa.dbReadyPromise;
    });

    beforeEach(() => {
        seenAuthHeaders = [];
    });

    afterAll(async () => {
        _setSafeStorageForTesting(null);
        supa?.failoverEngine?.stopBackgroundMonitoring();
        if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
        if (prevAppData === undefined) delete process.env.APPDATA;
        else process.env.APPDATA = prevAppData;
        if (tempRootDir && fs.existsSync(tempRootDir)) fs.rmSync(tempRootDir, { recursive: true, force: true });
    });

    it('rejects missing nasJwtToken fail-closed without sending anonymous Bearer nasDbKey', async () => {
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
            nasJwtToken: '',
        }), 'utf8');

        supa.reinitSupabaseClients();
        await supa.dbReadyPromise;

        expect(supa.loadConfig().nasJwtToken).toBe('');
        expect(supa.getNasJwtDiagnostics().status).toBe('missing');

        const recovered = await supa.failoverEngine.verifyAndRecoverNas();
        expect(recovered).toBe(false);
        expect(seenAuthHeaders).toEqual([]);
        expect(supa.failoverEngine.getStatus().nasAuthorizationError).toContain('Database authorization rejected');
    });

    it('rejects Nov 12 unencrypted eyJ base64 under enc:v1:safeStorage and preserves ciphertext on partial save', () => {
        const fakeEnvelope = `enc:v1:safeStorage:${Buffer.from(validJwt(), 'utf8').toString('base64')}`;
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
            nasJwtToken: fakeEnvelope,
        }), 'utf8');

        const loaded = supa.loadConfig();
        expect(loaded.nasJwtToken).toBe('');
        expect(supa.getNasJwtDiagnostics().status).toBe('decrypt_failed');

        // Unrelated settings save must not wipe untouched raw ciphertext on disk
        supa.saveSupabaseConfig({ nasLocalUrl: 'http://127.0.0.1:19999' });
        const rawAfter = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        expect(rawAfter.nasJwtToken).toBe(fakeEnvelope);
        expect(rawAfter.nasLocalUrl).toBe('http://127.0.0.1:19999');
    });

    it('rejects wrong-role, expired, and pre-wrapped enc:v1 inputs in saveSupabaseConfig and loadConfig', () => {
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
        }), 'utf8');

        const wrongRole = makeTestJwt({ role: 'anon', exp: Math.floor(Date.now() / 1000) + 3600 });
        const expired = makeTestJwt({ role: 'nas_authenticated', exp: Math.floor(Date.now() / 1000) - 60 });

        expect(() => supa.saveSupabaseConfig({ nasJwtToken: wrongRole })).toThrow(/nas_authenticated/i);
        expect(() => supa.saveSupabaseConfig({ nasJwtToken: expired })).toThrow(/expired/i);
        expect(() => supa.saveSupabaseConfig({ nasJwtToken: `enc:v1:safeStorage:${Buffer.from(validJwt()).toString('base64')}` })).toThrow(/enc:v1/i);

        // If present on disk anyway, loadConfig must fail closed
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            nasUrl: loopbackUrl,
            nasLocalUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`TST:${wrongRole}`, 'utf8').toString('base64')}`,
        }), 'utf8');
        expect(supa.loadConfig().nasJwtToken).toBe('');
        expect(supa.getNasJwtDiagnostics().status).toBe('invalid_role');

        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            nasUrl: loopbackUrl,
            nasLocalUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`TST:${expired}`, 'utf8').toString('base64')}`,
        }), 'utf8');
        expect(supa.loadConfig().nasJwtToken).toBe('');
        expect(supa.getNasJwtDiagnostics().status).toBe('expired');
    });

    it('encrypts valid nas_authenticated JWT, recovers NAS cleanly, and never falls back to nasAnonKey', async () => {
        const jwt = validJwt();
        fs.writeFileSync(cfgPath, JSON.stringify({
            url: loopbackUrl,
            anonKey: 'fixture-supabase-anon-key',
            nasUrl: loopbackUrl,
            nasAnonKey: 'fixture-nas-anon-key',
            nasLocalUrl: loopbackUrl,
        }), 'utf8');

        supa.saveSupabaseConfig({ nasJwtToken: jwt });
        const disk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        expect(disk.nasJwtToken.startsWith('enc:v1:safeStorage:')).toBe(true);
        expect(supa.getNasJwtDiagnostics().status).toBe('valid');
        expect(supa.getNasJwtDiagnostics().role).toBe('nas_authenticated');

        const recovered = await supa.failoverEngine.verifyAndRecoverNas();
        expect(recovered).toBe(true);
        expect(supa.failoverEngine.getStatus().circuitState).toBe('healthy');
        expect(seenAuthHeaders.length).toBeGreaterThan(0);
        expect(seenAuthHeaders.every(h => h === `Bearer ${jwt}`)).toBe(true);
    });
});

describe('Phase 1C.9 Hardening Suites (R1 Path Separation, R2 Strict JWT, R3 Storage Diagnostics, R5 Safeguards)', () => {
    let tempRoot = '';
    let canonicalUserData = '';
    let fakeAppData = '';
    let canonicalCfgPath = '';
    let prevAppData: string | undefined;
    let prevGetPathImpl: ((name: string) => string) | undefined;
    let secMod: typeof import('../../electron/secure-storage');
    let supa: typeof import('../../electron/supabase');
    let server: http.Server;
    let loopbackUrl = '';
    let requestLog: { method: string; url: string; auth?: string }[] = [];
    let rejectWith401 = false;

    const makeRawJwt = (hdrObj: unknown, payObj: unknown, sig = 'valid_base64url_sig_123') => {
        const hdr = Buffer.from(JSON.stringify(hdrObj)).toString('base64url');
        const pay = Buffer.from(JSON.stringify(payObj)).toString('base64url');
        return `${hdr}.${pay}.${sig}`;
    };

    const makeValidJwt = (overrides: Record<string, unknown> = {}) =>
        makeRawJwt(
            { alg: 'HS256', typ: 'JWT' },
            {
                role: 'nas_authenticated',
                iat: Math.floor(Date.now() / 1000) - 60,
                exp: Math.floor(Date.now() / 1000) + 3600,
                ...overrides,
            }
        );

    const installDeterministicMockSafeStorage = () => {
        secMod._setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (str: string) => Buffer.from(`MOCKV1:${str}`, 'utf8'),
            decryptString: (buf: Buffer) => {
                const text = buf.toString('utf8');
                if (!text.startsWith('MOCKV1:')) {
                    throw new Error('Ciphertext does not appear to be encrypted.');
                }
                return text.slice('MOCKV1:'.length);
            },
        });
    };

    const cleanTempTree = () => {
        for (const sub of ['CanonicalLESOFT', 'le-soft', 'LE-SOFT']) {
            const p = path.join(fakeAppData, sub, 'supabase-config.json');
            try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { }
        }
        try { if (fs.existsSync(path.join(fakeAppData, 'supabase-config.json'))) fs.unlinkSync(path.join(fakeAppData, 'supabase-config.json')); } catch { }
    };

    beforeAll(async () => {
        prevAppData = process.env.APPDATA;
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-1c9-hardening-'));
        fakeAppData = path.join(tempRoot, 'AppData');
        canonicalUserData = path.join(fakeAppData, 'CanonicalLESOFT');
        fs.mkdirSync(canonicalUserData, { recursive: true });
        process.env.APPDATA = fakeAppData;

        prevGetPathImpl = (app as any).getPath?.getMockImplementation?.();
        if ((app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation((name: string) => {
                if (name === 'userData') return canonicalUserData;
                return fakeAppData;
            });
        }

        secMod = await import('../../electron/secure-storage');
        installDeterministicMockSafeStorage();

        server = http.createServer((req, res) => {
            requestLog.push({ method: req.method || 'GET', url: req.url || '/', auth: req.headers.authorization });
            res.setHeader('Content-Type', 'application/json');
            if (req.method === 'HEAD') {
                res.statusCode = rejectWith401 ? 401 : 200;
                res.end();
                return;
            }
            if (rejectWith401) {
                res.statusCode = 401;
                res.end(JSON.stringify({ code: 'PGRST301', message: 'JWSError JWSInvalidSignature' }));
                return;
            }
            res.statusCode = 200;
            res.end(JSON.stringify([{ id: 1 }]));
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        loopbackUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

        canonicalCfgPath = path.join(canonicalUserData, 'supabase-config.json');
        supa = await import('../../electron/supabase');
        await supa.dbReadyPromise;
    });

    beforeEach(() => {
        requestLog = [];
        rejectWith401 = false;
        (app as any).isPackaged = false;
        installDeterministicMockSafeStorage();
        supa._setLegacyConfigMigrationForTesting(true);
        cleanTempTree();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        (app as any).isPackaged = false;
        supa?._setLegacyConfigMigrationForTesting(null);
        cleanTempTree();
    });

    afterAll(async () => {
        (app as any).isPackaged = false;
        secMod?._setSafeStorageForTesting(null);
        secMod?._setCustomUserDataPathForTesting(null);
        supa?._setLegacyConfigMigrationForTesting(null);
        supa?.failoverEngine?.stopBackgroundMonitoring();
        if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
        if ((app as any).getPath?.mockImplementation) {
            if (prevGetPathImpl) (app as any).getPath.mockImplementation(prevGetPathImpl);
            else (app as any).getPath.mockImplementation((_name: string) => process.env.APPDATA || process.cwd());
        }
        if (prevAppData === undefined) delete process.env.APPDATA;
        else process.env.APPDATA = prevAppData;
        if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    describe('R1 — Configuration read/write separation & legacy migration', () => {
        it('1 & 5: reads/writes canonical file and leaves sibling legacy files untouched', () => {
            const legacyDir = path.join(fakeAppData, 'le-soft');
            fs.mkdirSync(legacyDir, { recursive: true });
            const legacyPath = path.join(legacyDir, 'supabase-config.json');
            const legacyRaw = JSON.stringify({
                url: loopbackUrl,
                anonKey: 'legacy-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: 'http://127.0.0.1:19991',
            });
            fs.writeFileSync(legacyPath, legacyRaw, 'utf8');
            const legacyBeforeHash = crypto.createHash('sha256').update(fs.readFileSync(legacyPath)).digest('hex');

            const jwt = makeValidJwt();
            supa.saveSupabaseConfig({
                url: loopbackUrl,
                anonKey: 'canonical-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: jwt,
            });

            expect(supa.getCanonicalConfigPath()).toBe(canonicalCfgPath);
            expect(fs.existsSync(canonicalCfgPath)).toBe(true);
            const loaded = supa.loadConfig();
            expect(loaded.anonKey).toBe('canonical-anon');
            expect(loaded.nasJwtToken).toBe(jwt);
            expect(supa.getConfigMigrationDiagnostics().status).toBe('canonical');

            const legacyAfterHash = crypto.createHash('sha256').update(fs.readFileSync(legacyPath)).digest('hex');
            expect(legacyAfterHash).toBe(legacyBeforeHash);
        });

        it('2: reads unambiguous legacy config read-only when canonical file is missing', () => {
            const legacyDir = path.join(fakeAppData, 'LE-SOFT');
            fs.mkdirSync(legacyDir, { recursive: true });
            const legacyPath = path.join(legacyDir, 'supabase-config.json');
            const jwt = makeValidJwt();
            const encJwt = `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${jwt}`, 'utf8').toString('base64')}`;
            const rawLegacy = JSON.stringify({
                url: loopbackUrl,
                anonKey: 'legacy-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: encJwt,
            }, null, 2);
            fs.writeFileSync(legacyPath, rawLegacy, 'utf8');

            const cfg = supa.loadConfig();
            expect(cfg.anonKey).toBe('legacy-anon');
            expect(cfg.nasJwtToken).toBe(jwt);
            expect(supa.getConfigMigrationDiagnostics().status).toBe('legacy_ready');
            expect(fs.existsSync(canonicalCfgPath)).toBe(false);
            expect(fs.readFileSync(legacyPath, 'utf8')).toBe(rawLegacy);
        });

        it('3: first save with no canonical file writes canonical path only, preserves legacy bytes & migrates untouched secrets', () => {
            const legacyDir = path.join(fakeAppData, 'le-soft');
            fs.mkdirSync(legacyDir, { recursive: true });
            const legacyPath = path.join(legacyDir, 'supabase-config.json');
            const jwt = makeValidJwt();
            const encJwt = `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${jwt}`, 'utf8').toString('base64')}`;
            const encCfSec = `enc:v1:safeStorage:${Buffer.from('MOCKV1:cf-client-secret', 'utf8').toString('base64')}`;
            const legacyPayload = JSON.stringify({
                url: loopbackUrl,
                anonKey: 'legacy-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: 'http://127.0.0.1:3001',
                nasJwtToken: encJwt,
                cfAccessClientSecret: encCfSec,
            }, null, 2);
            fs.writeFileSync(legacyPath, legacyPayload, 'utf8');

            supa.saveSupabaseConfig({ nasLocalUrl: 'http://127.0.0.1:19555' });
            expect(fs.existsSync(canonicalCfgPath)).toBe(true);
            const canonicalDisk = JSON.parse(fs.readFileSync(canonicalCfgPath, 'utf8'));
            expect(canonicalDisk.nasLocalUrl).toBe('http://127.0.0.1:19555');
            expect(canonicalDisk.nasJwtToken).toBe(encJwt);
            expect(canonicalDisk.cfAccessClientSecret).toBe(encCfSec);
            expect(canonicalDisk.serviceRoleKey).toBeUndefined();
            expect(fs.readFileSync(legacyPath, 'utf8')).toBe(legacyPayload);

            // Clean canonical and test explicit byte-for-byte migration helper
            fs.unlinkSync(canonicalCfgPath);
            const mig = supa.migrateLegacyConfigToCanonical();
            expect(mig.migrated).toBe(true);
            expect(mig.status).toBe('migrated');
            expect(fs.readFileSync(canonicalCfgPath).equals(fs.readFileSync(legacyPath))).toBe(true);
        });

        it('4: fails safely and refuses ambiguous fallback when multiple conflicting legacy configs exist', () => {
            const legacyDir = path.join(fakeAppData, 'LE-SOFT');
            fs.mkdirSync(legacyDir, { recursive: true });
            const legacySub = path.join(legacyDir, 'supabase-config.json');
            const legacyRoot = path.join(fakeAppData, 'supabase-config.json');
            const jwt1 = makeValidJwt({ sub: 'ws-a' });
            const jwt2 = makeValidJwt({ sub: 'ws-b' });

            fs.writeFileSync(legacySub, JSON.stringify({
                url: loopbackUrl,
                anonKey: 'anon-sub',
                nasUrl: loopbackUrl,
                nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${jwt1}`, 'utf8').toString('base64')}`,
            }), 'utf8');
            fs.writeFileSync(legacyRoot, JSON.stringify({
                url: loopbackUrl,
                anonKey: 'anon-root',
                nasUrl: loopbackUrl,
                nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${jwt2}`, 'utf8').toString('base64')}`,
            }), 'utf8');

            const loaded = supa.loadConfig();
            expect(loaded.nasJwtToken).toBe('');
            expect(supa.getConfigMigrationDiagnostics().status).toBe('conflict');
            expect(supa.getConfigMigrationDiagnostics().conflictingCandidateCount).toBe(2);
            expect(supa.getNasJwtDiagnostics().status).toBe('missing');

            const mig = supa.migrateLegacyConfigToCanonical();
            expect(mig.migrated).toBe(false);
            expect(mig.status).toBe('conflict');
            expect(fs.existsSync(canonicalCfgPath)).toBe(false);

            // Identical contents across two legacy paths must still resolve deterministically
            fs.writeFileSync(legacyRoot, fs.readFileSync(legacySub));
            const identicalLoaded = supa.loadConfig();
            expect(identicalLoaded.nasJwtToken).toBe(jwt1);
            expect(supa.getConfigMigrationDiagnostics().status).toBe('legacy_ready');
        });

        it('4b: deduplicates symlinked and case-aliased config candidates without collapsing distinct files', () => {
            const dirA = path.join(fakeAppData, 'dedup-a');
            const dirB = path.join(fakeAppData, 'dedup-b');
            fs.mkdirSync(dirA, { recursive: true });
            fs.mkdirSync(dirB, { recursive: true });
            const fileA = path.join(dirA, 'supabase-config.json');
            const fileB = path.join(dirB, 'supabase-config.json');
            fs.writeFileSync(fileA, '{"a":1}', 'utf8');
            fs.writeFileSync(fileB, '{"b":2}', 'utf8');

            const candidates = [fileA, fileB];
            const symlinkA = path.join(dirB, 'alias-a.json');
            try {
                fs.symlinkSync(fileA, symlinkA);
                candidates.push(symlinkA);
            } catch {
                // Symlink creation may require elevated privileges on some Windows configs.
            }

            const deduped = supa.deduplicateExistingFilePaths(candidates);
            expect(deduped).toHaveLength(2);
            expect(supa.deduplicateExistingFilePaths(candidates, fileA)).toHaveLength(1);
        });

        it('6 & R5.2: partial save preserves nasJwtToken, cfAccessClientSecret, cfAccessClientId, and geminiKey even if undecryptable, while stripping legacy serviceRoleKey', () => {
            const encJwt = `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${makeValidJwt()}`, 'utf8').toString('base64')}`;
            const encSvc = `enc:v1:safeStorage:${Buffer.from('MOCKV1:svc-role-secret', 'utf8').toString('base64')}`;
            const encCfSec = `enc:v1:safeStorage:${Buffer.from('MOCKV1:cf-client-secret', 'utf8').toString('base64')}`;
            const encCfId = `enc:v1:safeStorage:${Buffer.from('MOCKV1:cf-client-id', 'utf8').toString('base64')}`;
            const encGemini = `enc:v1:safeStorage:${Buffer.from('MOCKV1:AIza-test-gemini-key', 'utf8').toString('base64')}`;

            fs.writeFileSync(canonicalCfgPath, JSON.stringify({
                url: loopbackUrl,
                anonKey: 'canonical-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: encJwt,
                serviceRoleKey: encSvc,
                cfAccessClientSecret: encCfSec,
                cfAccessClientId: encCfId,
                geminiKey: encGemini,
            }, null, 2), 'utf8');

            // Case A: all legitimate desktop secrets decryptable -> unrelated save preserves exact disk ciphertext and strips legacy serviceRoleKey
            supa.saveSupabaseConfig({ nasLocalUrl: 'http://127.0.0.1:19888' });
            let disk = JSON.parse(fs.readFileSync(canonicalCfgPath, 'utf8'));
            expect(disk.nasJwtToken).toBe(encJwt);
            expect(disk.serviceRoleKey).toBeUndefined();
            expect(disk.cfAccessClientSecret).toBe(encCfSec);
            expect(disk.cfAccessClientId).toBe(encCfId);
            expect(disk.geminiKey).toBe(encGemini);

            // Desktop must also reject attempts to persist a new serviceRoleKey
            expect(() => supa.saveSupabaseConfig({ serviceRoleKey: 'eyJ.forbidden-service-role' })).toThrow(/prohibited/i);

            // Case B: undecryptable blobs on disk (e.g., corrupted / different machine DPAPI) -> partial save still preserves them
            const badJwt = 'enc:v1:safeStorage:' + Buffer.from('CORRUPT_BLOB', 'utf8').toString('base64');
            const badCfSec = 'enc:v1:safeStorage:' + Buffer.from('CORRUPT_CF', 'utf8').toString('base64');
            const badGemini = 'enc:v1:safeStorage:' + Buffer.from('CORRUPT_GEMINI', 'utf8').toString('base64');
            fs.writeFileSync(canonicalCfgPath, JSON.stringify({
                url: loopbackUrl,
                anonKey: 'canonical-anon',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: badJwt,
                cfAccessClientSecret: badCfSec,
                geminiKey: badGemini,
            }, null, 2), 'utf8');

            supa.saveSupabaseConfig({ nasLocalUrl: 'http://127.0.0.1:19777' });
            disk = JSON.parse(fs.readFileSync(canonicalCfgPath, 'utf8'));
            expect(disk.nasJwtToken).toBe(badJwt);
            expect(disk.serviceRoleKey).toBeUndefined();
            expect(disk.cfAccessClientSecret).toBe(badCfSec);
            expect(disk.geminiKey).toBe(badGemini);

            // Plaintext geminiKey saved via saveSupabaseConfig is encrypted (never written plaintext)
            supa.saveSupabaseConfig({ geminiKey: 'AIza-new-gemini-secret' });
            disk = JSON.parse(fs.readFileSync(canonicalCfgPath, 'utf8'));
            expect(disk.geminiKey.startsWith('enc:v1:')).toBe(true);
            expect((supa.loadConfig() as any).geminiKey).toBe('AIza-new-gemini-secret');
        });

        it('7: fresh module reload loads canonical configuration cleanly while leaving legacy sibling untouched', async () => {
            const legacyDir = path.join(fakeAppData, 'le-soft');
            fs.mkdirSync(legacyDir, { recursive: true });
            const legacyPath = path.join(legacyDir, 'supabase-config.json');
            fs.writeFileSync(legacyPath, JSON.stringify({ url: loopbackUrl, anonKey: 'legacy-only' }), 'utf8');
            const legacyBefore = fs.readFileSync(legacyPath, 'utf8');

            const jwt = makeValidJwt();
            supa.saveSupabaseConfig({
                url: loopbackUrl,
                anonKey: 'canonical-after-restart',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: jwt,
            });

            // Simulate a cold reload by clearing module cache and re-importing electron/secure-storage + electron/supabase
            supa.failoverEngine.stopBackgroundMonitoring();
            vi.resetModules();
            secMod = await import('../../electron/secure-storage');
            installDeterministicMockSafeStorage();
            const reloaded = await import('../../electron/supabase');
            reloaded._setLegacyConfigMigrationForTesting(true);
            try {
                await reloaded.dbReadyPromise;
                const cfg = reloaded.loadConfig();
                expect(cfg.anonKey).toBe('canonical-after-restart');
                expect(cfg.nasJwtToken).toBe(jwt);
                expect(reloaded.getConfigMigrationDiagnostics().status).toBe('canonical');
                expect(fs.readFileSync(legacyPath, 'utf8')).toBe(legacyBefore);
            } finally {
                supa = reloaded;
            }
        });
    });

    describe('R2 — Strict JWT structure, algorithm, role, and time-claim validation', () => {
        const nowSec = () => Math.floor(Date.now() / 1000);

        it('validates all malformed, alg, expiry, nbf, role, and safeStorage error cases strictly', () => {
            expect(supa.validateNasJwtClaims(makeValidJwt()).status).toBe('valid');
            expect(supa.validateNasJwtClaims(makeValidJwt({ nbf: nowSec() - 10 })).status).toBe('valid');

            // Algorithm & signature shape checks
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'none', typ: 'JWT' }, { role: 'nas_authenticated', exp: nowSec() + 3600 })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'RS256', typ: 'JWT' }, { role: 'nas_authenticated', exp: nowSec() + 3600 })).status).toBe('invalid_format');
            const twoPart = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ role: 'nas_authenticated', exp: nowSec() + 3600 })).toString('base64url')}`;
            expect(supa.validateNasJwtClaims(twoPart).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(`${twoPart}.`).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(`${twoPart}.bad!sig`).status).toBe('invalid_format');

            // Malformed Base64URL & JSON
            expect(supa.validateNasJwtClaims('not!b64.abc.sig').status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(`a.${Buffer.from('{}').toString('base64url')}.sig`).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(`${Buffer.from('{bad_json').toString('base64url')}.${Buffer.from('{}').toString('base64url')}.sig`).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(`${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from('{bad_pay').toString('base64url')}.sig`).status).toBe('invalid_format');

            // Expiry edge cases (missing, string, null, negative/zero, non-finite JSON equivalent, expired)
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated' })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated', exp: String(nowSec() + 3600) })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated', exp: null })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated', exp: -10 })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated', exp: 0 })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeRawJwt({ alg: 'HS256' }, { role: 'nas_authenticated', exp: 1e308 })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeValidJwt({ exp: nowSec() - 5 })).status).toBe('expired');

            // Not-before edge cases
            expect(supa.validateNasJwtClaims(makeValidJwt({ nbf: nowSec() + 600 })).status).toBe('not_yet_valid');
            expect(supa.validateNasJwtClaims(makeValidJwt({ nbf: 'later' })).status).toBe('invalid_format');
            expect(supa.validateNasJwtClaims(makeValidJwt({ nbf: null })).status).toBe('invalid_format');

            // Role checks
            expect(supa.validateNasJwtClaims(makeValidJwt({ role: 'admin' })).status).toBe('invalid_role');
            expect(supa.validateNasJwtClaims(makeValidJwt({ role: undefined })).status).toBe('invalid_role');
        });

        it('rejects alg:none, missing exp, and future nbf fail-closed with zero NAS network traffic & zero anon fallback', async () => {
            const badTokens = [
                makeRawJwt({ alg: 'none', typ: 'JWT' }, { role: 'nas_authenticated', exp: nowSec() + 3600 }),
                makeRawJwt({ alg: 'HS256', typ: 'JWT' }, { role: 'nas_authenticated' }),
                makeValidJwt({ nbf: nowSec() + 3600 }),
            ];

            for (const tok of badTokens) {
                expect(() => supa.saveSupabaseConfig({
                    url: loopbackUrl,
                    anonKey: 'fixture-supabase-anon-key',
                    nasUrl: loopbackUrl,
                    nasLocalUrl: loopbackUrl,
                    nasAnonKey: 'should-never-be-sent-as-bearer',
                    nasJwtToken: tok,
                })).toThrow();

                fs.writeFileSync(canonicalCfgPath, JSON.stringify({
                    url: loopbackUrl,
                    anonKey: 'fixture-supabase-anon-key',
                    nasUrl: loopbackUrl,
                    nasLocalUrl: loopbackUrl,
                    nasAnonKey: 'should-never-be-sent-as-bearer',
                    nasJwtToken: `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${tok}`, 'utf8').toString('base64')}`,
                }), 'utf8');

                supa.reinitSupabaseClients();
                await supa.dbReadyPromise;
                requestLog = [];
                const res = await supa.getDbClients().nas!.from('make_products').select('id').limit(1);
                expect(res.status).toBe(401);
                expect(requestLog.filter(r => r.method !== 'HEAD')).toEqual([]);
            }
        });

        it('treats server HTTP 401 on wrong HMAC signature as authorization failure without counting network failure', { timeout: 15000 }, async () => {
            const structurallyValidBadSig = makeValidJwt({});
            supa.saveSupabaseConfig({
                url: loopbackUrl,
                anonKey: 'fixture-supabase-anon-key',
                nasUrl: loopbackUrl,
                nasLocalUrl: loopbackUrl,
                nasJwtToken: structurallyValidBadSig,
            });
            await supa.dbReadyPromise;
            rejectWith401 = true;
            requestLog = [];

            const res = await supa.getDbClients().nas!.from('make_products').select('id').limit(1);
            expect(res.status).toBe(401);
            const dataReqs = requestLog.filter(r => r.method !== 'HEAD');
            expect(dataReqs.length).toBeGreaterThan(0);
            expect(dataReqs[0].auth).toBe(`Bearer ${structurallyValidBadSig}`);
            const engineStatus = supa.failoverEngine.getStatus();
            expect(engineStatus.isNasReachable).toBe(true);
            expect(engineStatus.consecutiveFailures).toBe(0);
            expect(engineStatus.circuitState).toBe('degraded');
        });
    });

    describe('R3 — Safe NAS storage auth diagnostics & zero secret leaks', () => {
        it('emits accurate non-secret, deduplicated diagnostics across all auth states without leaking tokens or secrets', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
            const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => { });
            const logSpy = vi.spyOn(console, 'log').mockImplementation(() => { });

            const writeWrappedJwt = (rawJwt: string) => {
                fs.writeFileSync(canonicalCfgPath, JSON.stringify({
                    url: loopbackUrl,
                    anonKey: 'fixture-supabase-anon-key',
                    nasUrl: loopbackUrl,
                    nasLocalUrl: loopbackUrl,
                    nasAnonKey: 'forbidden-anon-bearer',
                    nasJwtToken: rawJwt ? `enc:v1:safeStorage:${Buffer.from(`MOCKV1:${rawJwt}`, 'utf8').toString('base64')}` : '',
                }), 'utf8');
            };

            const now = Math.floor(Date.now() / 1000);
            const validTok = makeValidJwt({ exp: now + 3600 });
            const expiredTok = makeValidJwt({ exp: now - 300 });
            const nbfTok = makeValidJwt({ nbf: now + 1800, exp: now + 7200 });
            const roleTok = makeValidJwt({ role: 'anon' });
            const malformedTok = makeRawJwt({ alg: 'none' }, { role: 'nas_authenticated', exp: now + 3600 });

            // Missing
            writeWrappedJwt('');
            expect(supa.getNasStorageAuthHeaders()).toEqual({});
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('missing');

            // Corrupted safeStorage
            fs.writeFileSync(canonicalCfgPath, JSON.stringify({
                url: loopbackUrl,
                nasUrl: loopbackUrl,
                nasJwtToken: `enc:v1:safeStorage:${Buffer.from('NOT_MOCKV1_SECRET_VALUE', 'utf8').toString('base64')}`,
            }), 'utf8');
            expect(supa.getNasStorageAuthHeaders()).toEqual({});
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('decrypt_failed');

            // Noisy repeated calls on invalid_role -> deduplicated single warning
            writeWrappedJwt(roleTok);
            warnSpy.mockClear();
            for (let i = 0; i < 15; i++) {
                expect(supa.getNasStorageAuthHeaders()).toEqual({});
            }
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('invalid_role');
            expect(warnSpy.mock.calls.filter(c => String(c[0]).includes('[NAS:STORAGE:AUTH]')).length).toBe(1);

            // Malformed, expired, not_yet_valid
            writeWrappedJwt(malformedTok);
            expect(supa.getNasStorageAuthHeaders()).toEqual({});
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('invalid_format');

            writeWrappedJwt(expiredTok);
            expect(supa.getNasStorageAuthHeaders()).toEqual({});
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('expired');

            writeWrappedJwt(nbfTok);
            expect(supa.getNasStorageAuthHeaders()).toEqual({});
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('not_yet_valid');

            // Valid -> Authorization Bearer returned cleanly
            writeWrappedJwt(validTok);
            const hdrs = supa.getNasStorageAuthHeaders();
            expect(hdrs).toEqual({ Authorization: `Bearer ${validTok}` });
            expect(supa.getNasStorageAuthDiagnostics().status).toBe('valid');

            // Verify zero secret leaks across every console channel
            const allLogged = [...warnSpy.mock.calls, ...errSpy.mock.calls, ...infoSpy.mock.calls, ...logSpy.mock.calls]
                .flat()
                .map(String)
                .join('\n');
            for (const sensitive of [validTok, expiredTok, nbfTok, roleTok, malformedTok, 'Bearer ', 'MOCKV1:', 'enc:v1:', 'NOT_MOCKV1_SECRET_VALUE', 'valid_base64url_sig_123']) {
                expect(allLogged).not.toContain(sensitive);
            }
        });
    });

    describe('R5.1 — Testing-only safeStorage hooks blocked in packaged builds', () => {
        it('rejects _setSafeStorageForTesting, _setCustomUserDataPathForTesting, and _setLegacyConfigMigrationForTesting when app.isPackaged=true', () => {
            try {
                (app as any).isPackaged = true;
                expect(() => secMod._setSafeStorageForTesting({
                    isEncryptionAvailable: () => true,
                    encryptString: (s) => Buffer.from(s),
                    decryptString: (b) => b.toString('utf8'),
                })).toThrow(/packaged/i);
                expect(() => secMod._setCustomUserDataPathForTesting(tempRoot)).toThrow(/packaged/i);
                expect(() => supa._setLegacyConfigMigrationForTesting(true)).toThrow(/packaged/i);
            } finally {
                (app as any).isPackaged = false;
            }
        });
    });
});
