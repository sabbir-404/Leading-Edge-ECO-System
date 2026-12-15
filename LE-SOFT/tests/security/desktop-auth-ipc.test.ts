import { beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { ipcMain } from 'electron';
import { SessionManager } from '../../electron/session-manager';

const ipcHandlers = new Map<string, Function>();
const rpcMock = vi.fn();
const saveSupabaseConfigMock = vi.fn();
const ensureNasReadyForAuthMock = vi.fn();
const clearSessionVaultMock = vi.fn();
const saveSessionVaultMock = vi.fn();
const loadSessionVaultMock = vi.fn();

let mockConfig: Record<string, any> = {
    nasTunnelUrl: 'https://db.lenas.me',
    nasUrl: 'http://100.88.85.6:3001',
    cfAccessClientId: '',
    cfAccessClientSecret: '',
    nasJwtToken: '',
};
let mockJwtDiag: any = {
    status: 'missing',
    role: null,
    expiresAtIso: null,
    detail: 'NAS database JWT is not configured.',
};
let mockFailoverStatus: any = {
    activeNasUrl: 'https://db.lenas.me',
    connectionTier: 'offline',
    isNasReachable: false,
    nasAuthorizationError: false,
};

vi.mock('electron', () => ({
    ipcMain: {
        handle: vi.fn((channel: string, listener: Function) => {
            ipcHandlers.set(channel, listener);
        }),
        on: vi.fn(),
        emit: vi.fn(),
        removeHandler: vi.fn(),
    },
    BrowserWindow: {
        getFocusedWindow: vi.fn(() => null),
        getAllWindows: vi.fn(() => []),
    },
    app: {
        getPath: vi.fn(() => process.cwd()),
        isPackaged: true,
        getName: vi.fn().mockReturnValue('LESOFT'),
        getVersion: vi.fn().mockReturnValue('1.9.2'),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
        showMessageBox: vi.fn(),
    },
}));

vi.mock('../../electron/runtime-environment', () => ({
    getRuntimeEnvironment: vi.fn(() => 'production'),
    isNonProductionEnvironment: vi.fn(() => false),
    isLoopbackEndpoint: vi.fn(() => false),
    isAllowedNonProductionEndpoint: vi.fn(() => false),
    assertNonProductionEndpoints: vi.fn(),
}));

vi.mock('../../electron/supabase', () => {
    const nasClientObj = {
        rpc: (...args: any[]) => rpcMock(...args),
        from: vi.fn(),
    };
    return {
        default: { from: vi.fn(), rpc: (...args: any[]) => rpcMock(...args) },
        supabase: { from: vi.fn(), rpc: (...args: any[]) => rpcMock(...args) },
        supabaseAdmin: null,
        nasClient: nasClientObj,
        isNasOnline: false,
        decryptEmbeddedCredentials: vi.fn(),
        bootstrapPublicClientConfig: vi.fn(() => false),
        reinitSupabaseClients: vi.fn(),
        getNasStorageUrl: vi.fn(),
        getNasStorageCandidates: vi.fn(() => []),
        getCfAccessHeaders: vi.fn(() => ({})),
        getNasStorageAuthHeaders: vi.fn(() => ({})),
        loadConfig: vi.fn(() => mockConfig),
        saveSupabaseConfig: (...args: any[]) => saveSupabaseConfigMock(...args),
        getDbClients: vi.fn(() => ({ nas: nasClientObj, supabase: null, active: nasClientObj })),
        getNasJwtDiagnostics: vi.fn(() => mockJwtDiag),
        validateNasJwtClaims: vi.fn((token: string) => {
            if (token === 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoibmFzX2F1dGhlbnRpY2F0ZWQiLCJleHAiOjQ3MDAwMDAwMDB9.validSig') {
                return { status: 'valid', role: 'nas_authenticated', expiresAtIso: '2118-01-01T00:00:00.000Z', detail: 'Valid' };
            }
            return { status: 'invalid_role', role: 'anon', expiresAtIso: null, detail: 'NAS JWT role must be nas_authenticated' };
        }),
        ensureNasReadyForAuth: (...args: any[]) => ensureNasReadyForAuthMock(...args),
        failoverEngine: {
            getStatus: vi.fn(() => mockFailoverStatus),
        },
    };
});

vi.mock('electron-updater', () => ({
    autoUpdater: { checkForUpdates: vi.fn(), on: vi.fn() },
}));

vi.mock('../../electron/field-encryption', () => ({
    encryptObject: vi.fn((x) => x),
    encryptField: vi.fn((x) => x),
    decryptRows: vi.fn((x) => x),
    decryptObject: vi.fn((x) => x),
    decryptField: vi.fn((x) => x),
}));

vi.mock('../../electron/write-queue', () => ({
    enqueue: vi.fn(),
    enqueueGraph: vi.fn(),
    getQueueStats: vi.fn().mockReturnValue({ queueLength: 0 }),
}));

vi.mock('../../electron/cache-manager', () => ({
    preloadCache: vi.fn(),
    getCacheStats: vi.fn().mockReturnValue({}),
    get: vi.fn().mockReturnValue(null),
    invalidate: vi.fn(),
    clearAll: vi.fn(),
}));

vi.mock('../../electron/session-vault', () => ({
    saveSession: (...args: any[]) => saveSessionVaultMock(...args),
    loadSession: (...args: any[]) => loadSessionVaultMock(...args),
    clearSession: (...args: any[]) => clearSessionVaultMock(...args),
}));

vi.mock('../../electron/license-manager', () => ({
    getMachineId: vi.fn().mockReturnValue('LE-TEST-MACHINE-ID'),
    isLicensed: vi.fn().mockReturnValue({ valid: true, machineId: 'LE-TEST-MACHINE-ID', version: 2 }),
    saveLicense: vi.fn().mockReturnValue({ success: true }),
}));

vi.mock('../../electron/device-monitor', () => ({
    getConnectedDevices: vi.fn().mockReturnValue([]),
    setBackupNode: vi.fn(),
    registerDevice: vi.fn().mockResolvedValue(undefined),
    DEVICE_ID: 'TEST-DEVICE-01',
}));

vi.mock('../../electron/services/auth/WorkstationEnrollmentService', () => ({
    probeWorkstationEnrollmentStatus: vi.fn().mockResolvedValue({
        enrollmentServiceReachable: false,
        enrollmentEnabled: false,
        enrollmentEndpoint: null,
        hasStoredEnrollment: false,
        jwtNeedsRefresh: true,
    }),
    trySilentRefreshWorkstationJwt: vi.fn().mockResolvedValue({ refreshed: false, errorCode: 'NOT_ENROLLED' }),
    enrollWorkstationOnLogin: vi.fn().mockResolvedValue({ attempted: false, authenticated: false, errorCode: 'ENROLLMENT_UNAVAILABLE' }),
    initializeWorkstationProvisioning: vi.fn().mockResolvedValue({ migratedLegacyConfig: false, refreshedJwt: false, revoked: false, jwtStatus: 'missing' }),
}));

const VALID_TEST_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoibmFzX2F1dGhlbnRpY2F0ZWQiLCJleHAiOjQ3MDAwMDAwMDB9.validSig';

describe('Desktop Auth IPC End-to-End Handler Boundaries', () => {
    beforeAll(async () => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: Function) => {
            ipcHandlers.set(channel, listener);
        });
        const { registerHandlers } = await import('../../electron/ipc-handlers');
        registerHandlers();
    }, 30000);

    beforeEach(() => {
        SessionManager.clearSession();
        vi.clearAllMocks();
        loadSessionVaultMock.mockResolvedValue(null);
        ensureNasReadyForAuthMock.mockResolvedValue({ rpc: (...args: any[]) => rpcMock(...args) });
        mockConfig = {
            nasTunnelUrl: 'https://db.lenas.me',
            nasUrl: 'http://100.88.85.6:3001',
            cfAccessClientId: '',
            cfAccessClientSecret: '',
            nasJwtToken: '',
        };
        mockJwtDiag = {
            status: 'missing',
            role: null,
            expiresAtIso: null,
            detail: 'NAS database JWT is not configured.',
        };
        mockFailoverStatus = {
            activeNasUrl: 'https://db.lenas.me',
            connectionTier: 'offline',
            isNasReachable: false,
            nasAuthorizationError: false,
        };
    });

    it('rejects invalid password cleanly without creating a privileged session', async () => {
        rpcMock.mockResolvedValueOnce({
            data: null,
            error: { authenticated: false, error_code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' },
        });
        const authHandler = ipcHandlers.get('authenticate-user')!;
        const res = await authHandler({}, { username: 'sabbirsuperadmin', password: 'WrongPassword!' });

        expect(res.success).toBe(false);
        expect(res.errorCode).toBe('INVALID_CREDENTIALS');
        expect(SessionManager.getSession()).toBeNull();
        expect(saveSessionVaultMock).not.toHaveBeenCalled();
    });

    it('classifies Cloudflare Access 403 and NAS JWT PGRST301 distinctly without falling back to offline vault', async () => {
        const authHandler = ipcHandlers.get('authenticate-user')!;

        rpcMock.mockResolvedValueOnce({
            data: null,
            error: { code: 'CF_ACCESS_DENIED', message: 'Cloudflare Access denied workstation access (403).' },
        });
        const cfRes = await authHandler({}, { username: 'sabbirsuperadmin', password: 'AnyPassword!' });
        expect(cfRes.success).toBe(false);
        expect(cfRes.errorCode).toBe('CF_ACCESS_DENIED');
        expect(loadSessionVaultMock).not.toHaveBeenCalled();

        rpcMock.mockResolvedValueOnce({
            data: null,
            error: { code: 'PGRST301', message: 'Database authorization rejected: NAS database credential missing' },
        });
        const jwtRes = await authHandler({}, { username: 'sabbirsuperadmin', password: 'AnyPassword!' });
        expect(jwtRes.success).toBe(false);
        expect(jwtRes.errorCode).toBe('NAS_JWT_INVALID');
        expect(loadSessionVaultMock).not.toHaveBeenCalled();
    });

    it('authenticates superadmin, validates & revokes session, and rejects expired/revoked sessions', async () => {
        const authHandler = ipcHandlers.get('authenticate-user')!;
        const validateHandler = ipcHandlers.get('validate-operator-session')!;
        const clearHandler = ipcHandlers.get('clear-session')!;
        const saveConfigHandler = ipcHandlers.get('save-supabase-config')!;

        const futureExpiry = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
        rpcMock.mockResolvedValueOnce({
            data: {
                authenticated: true,
                session_token: 'b'.repeat(64),
                expires_at: futureExpiry,
                user: {
                    id: 9,
                    username: 'sabbirsuperadmin',
                    full_name: 'Sabbir Superadmin',
                    role: 'superadmin',
                    is_active: 1,
                    group_id: 1,
                    user_groups: { is_active: true, permissions: { all: true } },
                },
            },
            error: null,
        });

        const loginRes = await authHandler({}, { username: 'sabbirsuperadmin', password: 'SyntheticValidPassword#9' });
        expect(loginRes.success).toBe(true);
        expect(loginRes.user.id).toBe(9);
        expect(loginRes.user.role).toBe('superadmin');
        expect(SessionManager.getSession()?.role).toBe('superadmin');
        expect(SessionManager.getOperatorSessionExpiresAt()).toBe(futureExpiry);
        expect(saveSessionVaultMock).toHaveBeenCalledWith(expect.objectContaining({
            id: 9,
            username: 'sabbirsuperadmin',
            expires_at: futureExpiry,
        }));

        // Superadmin can invoke superadmin-only save-supabase-config
        const cfgSaveRes = await saveConfigHandler({}, { nasTunnelUrl: 'https://db.lenas.me' });
        expect(cfgSaveRes.success).toBe(true);

        // Active server-verified session validates cleanly
        rpcMock.mockResolvedValueOnce({ data: { valid: true, user_id: 9 }, error: null });
        const valOk = await validateHandler({});
        expect(valOk.valid).toBe(true);

        // Server-revoked session clears local state fail-closed
        rpcMock.mockResolvedValueOnce({ data: { valid: false }, error: null });
        const valRevoked = await validateHandler({});
        expect(valRevoked.valid).toBe(false);
        expect(valRevoked.reason).toBe('REVOKED_OR_EXPIRED');
        expect(SessionManager.getSession()).toBeNull();
        expect(clearSessionVaultMock).toHaveBeenCalled();

        // Re-login and verify explicit logout revokes server token
        rpcMock.mockResolvedValueOnce({
            data: {
                authenticated: true,
                session_token: 'c'.repeat(64),
                expires_at: futureExpiry,
                user: {
                    id: 9,
                    username: 'sabbirsuperadmin',
                    full_name: 'Sabbir Superadmin',
                    role: 'superadmin',
                    is_active: 1,
                    group_id: 1,
                    user_groups: { is_active: true, permissions: { all: true } },
                },
            },
            error: null,
        });
        await authHandler({}, { username: 'sabbirsuperadmin', password: 'SyntheticValidPassword#9' });
        rpcMock.mockResolvedValueOnce({ data: true, error: null });
        const logoutRes = await clearHandler({});
        expect(logoutRes.success).toBe(true);
        expect(rpcMock).toHaveBeenCalledWith('erp_revoke_operator_session', { p_session_token: 'c'.repeat(64) });
        expect(SessionManager.getSession()).toBeNull();
    });

    it('keeps non-superadmin users restricted from superadmin-only IPCs', async () => {
        const authHandler = ipcHandlers.get('authenticate-user')!;
        const saveConfigHandler = ipcHandlers.get('save-supabase-config')!;

        rpcMock.mockResolvedValueOnce({
            data: {
                authenticated: true,
                session_token: 'd'.repeat(64),
                expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
                user: {
                    id: 15,
                    username: 'sales_staff',
                    full_name: 'Sales Staff',
                    role: 'salesman',
                    is_active: 1,
                    group_id: 3,
                    user_groups: { is_active: true, permissions: { make: true, read_make: true } },
                },
            },
            error: null,
        });

        const loginRes = await authHandler({}, { username: 'sales_staff', password: 'SyntheticSalesPassword#15' });
        expect(loginRes.success).toBe(true);
        expect(loginRes.user.role).toBe('salesman');

        await expect(saveConfigHandler({}, { nasTunnelUrl: 'https://db.lenas.me' })).rejects.toThrow(
            /Unauthorized: Superadmin access required/i
        );
    });

    it('permits initial pre-login workstation setup ONLY while unconfigured without exposing technical prelogin fields', async () => {
        const statusHandler = ipcHandlers.get('get-prelogin-connection-status')!;
        const bootstrapHandler = ipcHandlers.get('save-initial-workstation-config')!;

        // 1. Fresh workstation pre-login status hides technical internals (JWT status, URLs, flags)
        const initialStatus = await statusHandler({});
        expect(initialStatus).toEqual({ serviceReady: false });
        expect(initialStatus.nasJwtStatus).toBeUndefined();
        expect(initialStatus.nasTunnelUrl).toBeUndefined();
        expect(initialStatus.activeNasUrl).toBeUndefined();

        // Rejects attacker tunnel URL without leaking technical details in error message
        const badUrl = await bootstrapHandler({}, { nasTunnelUrl: 'https://evil.example' });
        expect(badUrl.success).toBe(false);
        expect(badUrl.error).not.toMatch(/TrueNAS|Cloudflare|db\.lenas\.me/i);

        // Rejects serviceRoleKey
        const badServiceKey = await bootstrapHandler({}, { serviceRoleKey: 'secret' });
        expect(badServiceKey.success).toBe(false);

        // Rejects invalid JWT role without leaking JWT internals
        const badJwt = await bootstrapHandler({}, { nasJwtToken: 'a.b.c' });
        expect(badJwt.success).toBe(false);
        expect(badJwt.error).not.toMatch(/JWT|TrueNAS|PostgREST/i);

        // Accepts valid approved tunnel + CF Access + valid nas_authenticated JWT
        const goodSave = await bootstrapHandler({}, {
            nasTunnelUrl: 'https://db.lenas.me',
            cfAccessClientId: 'test-client-id.access',
            cfAccessClientSecret: 'test-secret-value',
            nasJwtToken: VALID_TEST_JWT,
        });
        expect(goodSave.success).toBe(true);
        expect(goodSave.status).toEqual(expect.objectContaining({ serviceReady: expect.any(Boolean) }));
        expect(saveSupabaseConfigMock).toHaveBeenCalledWith(expect.objectContaining({
            nasTunnelUrl: 'https://db.lenas.me',
            cfAccessClientId: 'test-client-id.access',
            cfAccessClientSecret: 'test-secret-value',
            nasJwtToken: VALID_TEST_JWT,
        }));

        // 2. Once workstation is configured, valid, and reachable -> unauthenticated overwrite MUST fail closed!
        mockConfig = {
            nasTunnelUrl: 'https://db.lenas.me',
            nasUrl: 'http://100.88.85.6:3001',
            cfAccessClientId: 'test-client-id.access',
            cfAccessClientSecret: 'test-secret-value',
            nasJwtToken: VALID_TEST_JWT,
        };
        mockJwtDiag = { status: 'valid', role: 'nas_authenticated', expiresAtIso: '2118-01-01T00:00:00.000Z', detail: 'Valid' };
        mockFailoverStatus = {
            activeNasUrl: 'https://db.lenas.me',
            connectionTier: 'nas_tunnel',
            isNasReachable: true,
            nasAuthorizationError: false,
        };

        const configuredStatus = await statusHandler({});
        expect(configuredStatus).toEqual({ serviceReady: true });
        expect(configuredStatus.canBootstrapConnection).toBeUndefined();

        const blockedOverwrite = await bootstrapHandler({}, { nasTunnelUrl: 'https://db.lenas.me' });
        expect(blockedOverwrite.success).toBe(false);
        expect(blockedOverwrite.error).not.toMatch(/TrueNAS|Cloudflare|JWT/i);
    });

    it('normalizes brute-force lockouts and login tracking case-insensitively across attempts', async () => {
        const authHandler = ipcHandlers.get('authenticate-user')!;
        mockConfig = {
            nasTunnelUrl: 'https://db.lenas.me',
            nasUrl: 'http://100.88.85.6:3001',
            cfAccessClientId: 'test-client-id.access',
            cfAccessClientSecret: 'test-secret-value',
            nasJwtToken: VALID_TEST_JWT,
        };
        mockJwtDiag = { status: 'valid', role: 'nas_authenticated', expiresAtIso: '2118-01-01T00:00:00.000Z', detail: 'Valid' };
        mockFailoverStatus = {
            activeNasUrl: 'http://100.88.85.6:3001',
            connectionTier: 'nas_public',
            isNasReachable: true,
            nasAuthorizationError: false,
        };

        for (const variant of ['Dev_CaseTest', '  dev_casetest ', 'DEV_CASETEST', 'Dev_CaseTest', 'dev_caseTest']) {
            rpcMock.mockResolvedValueOnce({
                data: { authenticated: false, error_code: 'INVALID_CREDENTIALS', message: 'Invalid username or password.' },
                error: null,
            });
            const denied = await authHandler({}, { username: variant, password: 'WrongPassword!' });
            expect(denied.success).toBe(false);
            expect(denied.errorCode).toBe('INVALID_CREDENTIALS');
        }

        const locked = await authHandler({}, { username: 'dev_casetest', password: 'AnyPassword!' });
        expect(locked.success).toBe(false);
        expect(locked.error).toMatch(/Too many failed attempts/i);
    });
});
