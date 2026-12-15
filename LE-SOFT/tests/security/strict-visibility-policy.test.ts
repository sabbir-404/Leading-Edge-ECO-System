import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SessionManager } from '../../electron/session-manager';
import {
    FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
    FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE,
    isTechnicalErrorText,
    sanitizeDiagnosticText,
    sanitizeUserFacingErrorMessage,
} from '../../electron/utils/visibilityPolicy';

const {
    ipcHandlers,
    ensureNasReadyForAuthMock,
    rpcMock,
    tableSelectMock,
    loadSessionVaultMock,
} = vi.hoisted(() => ({
    ipcHandlers: new Map<string, (...args: any[]) => any>(),
    ensureNasReadyForAuthMock: vi.fn(),
    rpcMock: vi.fn(),
    tableSelectMock: vi.fn(),
    loadSessionVaultMock: vi.fn(),
}));

const mockConfig = {
    nasTunnelUrl: 'https://db.lenas.me',
    nasUrl: 'http://100.88.85.6:3001',
    nasLocalUrl: 'http://192.168.1.14:3001',
    nasTunnelStorageUrl: 'https://storage.lenas.me',
    cfAccessClientId: 'cf-client-id.access',
    cfAccessClientSecret: 'cf-super-secret-value',
    nasJwtToken: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoibmFzX2F1dGhlbnRpY2F0ZWQiLCJleHAiOjQ3MDAwMDAwMDB9.validSig',
    geminiKey: 'AIza-secret-test-key',
};

const mockNasClient = {
    rpc: (...args: any[]) => rpcMock(...args),
    from: (table: string) => ({
        select: (...args: any[]) => {
            const chain: any = {
                eq: () => chain,
                order: () => chain,
                limit: () => tableSelectMock(table, ...args),
                maybeSingle: () => tableSelectMock(table, ...args),
                abortSignal: () => chain,
                then: (resolve: any, reject: any) => Promise.resolve(tableSelectMock(table, ...args)).then(resolve, reject),
            };
            return chain;
        },
        insert: () => ({
            select: () => ({
                single: () => Promise.resolve({ data: null, error: { code: '08006', message: 'ECONNREFUSED 100.88.85.6:3001 TrueNAS PostgREST unreachable' } }),
                then: (resolve: any, reject: any) => Promise.resolve({ data: null, error: { code: '08006', message: 'ECONNREFUSED 100.88.85.6:3001 TrueNAS PostgREST unreachable' } }).then(resolve, reject),
            }),
        }),
    }),
};

vi.mock('electron', () => ({
    app: {
        getPath: vi.fn().mockReturnValue('/tmp/lesoft-visibility-test'),
        getVersion: vi.fn().mockReturnValue('1.9.2'),
        isPackaged: false,
        on: vi.fn(),
        relaunch: vi.fn(),
        exit: vi.fn(),
    },
    ipcMain: {
        handle: vi.fn(),
        removeHandler: vi.fn(),
        on: vi.fn(),
    },
    dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
    BrowserWindow: {
        getAllWindows: vi.fn().mockReturnValue([]),
        fromWebContents: vi.fn().mockReturnValue(null),
    },
    safeStorage: {
        isEncryptionAvailable: vi.fn().mockReturnValue(true),
        encryptString: vi.fn((s: string) => Buffer.from(s, 'utf8')),
        decryptString: vi.fn((b: Buffer) => b.toString('utf8')),
    },
    Notification: vi.fn().mockImplementation(() => ({ on: vi.fn(), show: vi.fn() })),
}));

vi.mock('electron-updater', () => ({
    autoUpdater: {
        on: vi.fn(),
        checkForUpdates: vi.fn().mockResolvedValue(null),
        downloadUpdate: vi.fn().mockResolvedValue(null),
        quitAndInstall: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => ({
    default: mockNasClient,
    supabaseClient: null,
    nasClient: mockNasClient,
    isNasOnline: vi.fn().mockReturnValue(true),
    decryptEmbeddedCredentials: vi.fn(),
    bootstrapPublicClientConfig: vi.fn(),
    reinitSupabaseClients: vi.fn(),
    getNasStorageUrl: vi.fn().mockReturnValue('https://storage.lenas.me'),
    getNasStorageCandidates: vi.fn().mockReturnValue([]),
    getCfAccessHeaders: vi.fn().mockReturnValue({}),
    getNasStorageAuthHeaders: vi.fn().mockReturnValue({}),
    loadConfig: vi.fn(() => ({ ...mockConfig })),
    saveSupabaseConfig: vi.fn(),
    getDbClients: vi.fn(() => ({ nas: mockNasClient, supabase: null, active: mockNasClient })),
    getNasJwtDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated', expiresAtIso: '2118-01-01T00:00:00.000Z', detail: 'Valid' })),
    ensureNasReadyForAuth: ensureNasReadyForAuthMock,
    validateNasJwtClaims: vi.fn().mockReturnValue({ status: 'valid', role: 'nas_authenticated', detail: 'Valid' }),
    failoverEngine: {
        getStatus: vi.fn().mockReturnValue({
            activeTarget: 'nas',
            supabaseAdminConfigured: false,
            circuitState: 'healthy',
            connectionTier: 'nas_tunnel',
            activeNasUrl: 'https://db.lenas.me',
            isNasReachable: true,
            nasAuthorizationError: null,
            consecutiveFailures: 0,
            pendingReconciliationCount: 0,
            pendingMirrorRetriesCount: 0,
            lastHealthCheckTime: Date.now(),
            metrics: { totalQueries: 1, nasQueries: 1, supabaseQueries: 0, failedNasQueries: 0, failoverQueries: 0, reconciledWrites: 0, lastQueryDurationMs: 12 },
            freshness: { isFallbackReady: false, lastSuccessfulMirrorTime: null, lastBootstrapTime: null, productCount: 0, categoryCount: 0, orderCount: 0, pendingMirrorRetriesCount: 0, storageUsageMb: 0, storageLimitMb: 0, storageWarningState: 'ok' },
        }),
        executeRead: vi.fn(),
        reconcileFallbackWrites: vi.fn().mockResolvedValue({ reconciled: 0, failed: 0 }),
        maintainSupabaseRetention: vi.fn().mockResolvedValue({ pruned: 0 }),
        bootstrapFallbackDataset: vi.fn().mockResolvedValue({ ok: true }),
    },
}));

vi.mock('../../electron/services/auth/WorkstationEnrollmentService', () => ({
    probeWorkstationEnrollmentStatus: vi.fn().mockResolvedValue({
        enrollmentServiceReachable: false,
        enrollmentEnabled: false,
        enrollmentEndpoint: null,
        hasStoredEnrollment: false,
        jwtNeedsRefresh: false,
    }),
    trySilentRefreshWorkstationJwt: vi.fn().mockResolvedValue({ refreshed: false }),
    enrollWorkstationOnLogin: vi.fn().mockResolvedValue({ attempted: false, authenticated: false }),
    initializeWorkstationProvisioning: vi.fn().mockResolvedValue({ migratedLegacyConfig: false, refreshedJwt: false, revoked: false, jwtStatus: 'valid' }),
}));

vi.mock('../../electron/session-vault', () => ({
    saveSession: vi.fn().mockResolvedValue(undefined),
    loadSession: loadSessionVaultMock,
    clearSession: vi.fn(),
}));

vi.mock('../../electron/device-monitor', () => ({
    getConnectedDevices: vi.fn().mockReturnValue([]),
    setBackupNode: vi.fn().mockReturnValue(true),
    registerDevice: vi.fn().mockResolvedValue(undefined),
    DEVICE_ID: 'TEST-DEVICE-VISIBILITY',
}));

vi.mock('../../electron/cache-manager', () => ({
    preloadCache: vi.fn().mockResolvedValue(undefined),
    getCacheStats: vi.fn().mockReturnValue({}),
    getCachedTable: vi.fn().mockReturnValue(null),
    invalidate: vi.fn(),
    clearAll: vi.fn(),
}));

vi.mock('../../electron/services/media/MediaProtocolService', () => ({
    MediaProtocolService: {
        getInstance: () => ({
            diagnoseImage: vi.fn().mockResolvedValue({
                sourceType: 'nas_storage',
                normalizedSource: 'https://storage.lenas.me/files/test.jpg',
                exists: false,
                loadDurationMs: 25,
                httpStatus: 503,
                failureReason: 'TrueNAS storage timeout at https://storage.lenas.me',
            }),
        }),
    },
}));

describe('Strict Technical Information Visibility Policy', () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const monorepoRoot = path.resolve(repoRoot, '..');

    beforeAll(async () => {
        const { ipcMain } = await import('electron');
        (ipcMain as any).handle = vi.fn((channel: string, listener: (...args: any[]) => any) => {
            ipcHandlers.set(channel, listener);
        });
        const { registerHandlers } = await import('../../electron/ipc-handlers');
        registerHandlers();
    }, 30000);

    beforeEach(() => {
        SessionManager.clearSession();
        vi.clearAllMocks();
        loadSessionVaultMock.mockResolvedValue(null);
        ensureNasReadyForAuthMock.mockResolvedValue(mockNasClient);
        tableSelectMock.mockResolvedValue({ data: [{ id: 1 }], error: null, count: 1, status: 200 });
    });

    describe('1. Error and Diagnostic Sanitization Helpers', () => {
        it('redacts technical infrastructure errors into friendly messages for non-superadmins', () => {
            const techSamples = [
                'TrueNAS PostgreSQL client is not initialized.',
                'PostgREST PGRST301 JWT expired at https://db.lenas.me',
                'Cloudflare Access rejected gateway credentials for 100.88.85.6:3001',
                'connect ECONNREFUSED 192.168.1.14:3001',
                'SQLite DurableOutbox failed on schema relation "make_orders"',
                'Supabase mirror failed via RPC erp_authenticate_operator',
            ];

            for (const msg of techSamples) {
                expect(isTechnicalErrorText(msg), `Expected technical detection for: ${msg}`).toBe(true);
                expect(sanitizeUserFacingErrorMessage(new Error(msg), false)).toBe(FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE);
            }

            // Domain errors remain intact for normal users
            expect(sanitizeUserFacingErrorMessage(new Error('Invalid username or password.'), false)).toBe('Invalid username or password.');
            expect(sanitizeUserFacingErrorMessage(new Error('Discount exceeds maximum allowed percentage.'), false)).toBe('Discount exceeds maximum allowed percentage.');
        });

        it('strips JWTs, passwords, secrets, and private LAN/Tailscale endpoints even in superadmin diagnostics', () => {
            const raw = 'Query failed against http://100.88.85.6:3001 with Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and password=SuperSecret99 and cfAccessClientSecret="secret_abc_123"';
            const cleaned = sanitizeDiagnosticText(raw);
            expect(cleaned).not.toContain('100.88.85.6');
            expect(cleaned).not.toContain('eyJhbGciOiJIUzI1NiJ9');
            expect(cleaned).not.toContain('SuperSecret99');
            expect(cleaned).not.toContain('secret_abc_123');
            expect(cleaned).toContain('[PRIVATE_ENDPOINT]');
            expect(cleaned).toContain('[REDACTED');
        });
    });

    describe('2. IPC Role Enforcement (Superadmin Only vs Ordinary Users & Unauthenticated)', () => {
        const superadminOnlyChannels = [
            'get-superadmin-database-status',
            'ping-supabase',
            'check-website-status',
            'get-db-connection-state',
            'get-db-status',
            'get-db-monitoring',
            'get-supabase-config',
            'get-nas-connection-status',
            'get-stability-diagnostics',
            'get-outbox-status',
            'get-dead-letter-operations',
            'get-supabase-quota-status',
            'audit-supabase-quota',
            'get-consolidated-health',
            'get-pending-uploads',
            'get-telemetry-status',
            'set-telemetry-enabled',
            'send-diagnostic-test',
            'export-diagnostic-log',
            'get-admin-error-reports',
            'prune-remote-reports',
            'get-network-config',
            'test-server-connection',
            'list-db-backups',
            'trigger-db-reconcile',
            'trigger-retention-cleanup',
            'trigger-db-bootstrap',
            'replay-dead-letter-operation',
            'replay-all-dead-letters',
        ];

        it('denies every technical/health/diagnostic IPC channel when unauthenticated or logged in as non-superadmin (including admin, manager, salesman, designer, auditor)', async () => {
            for (const ch of superadminOnlyChannels) {
                const handler = ipcHandlers.get(ch);
                expect(handler, `Channel ${ch} should be registered`).toBeDefined();

                SessionManager.clearSession();
                const unauthPromise = ch === 'get-admin-error-reports' || ch === 'prune-remote-reports'
                    ? handler!({}, {})
                    : handler!({}, 'arg');
                await expect(unauthPromise).rejects.toThrow(/Unauthorized/i);
            }

            const restrictedRoles = ['admin', 'manager', 'salesman', 'designer', 'factory_manager', 'auditor', 'operator'];
            for (const role of restrictedRoles) {
                SessionManager.setSession({ id: 50, username: `user_${role}`, role, permissions: { all: true } });
                for (const ch of superadminOnlyChannels) {
                    const handler = ipcHandlers.get(ch)!;
                    if (ch === 'get-admin-error-reports' || ch === 'prune-remote-reports') {
                        const res = await handler({}, {});
                        expect(res.success).toBe(false);
                        expect(String(res.error)).toMatch(/Superadmin/i);
                    } else {
                        await expect(handler({}, {})).rejects.toThrow(/Unauthorized|Forbidden/i);
                    }
                }
            }
        });

        it('grants superadmin access to live Database Status snapshot without leaking credentials or private endpoints', async () => {
            SessionManager.setSession({ id: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: { all: true } });
            const handler = ipcHandlers.get('get-superadmin-database-status')!;
            expect(handler).toBeDefined();

            // Force live probe (portal/website calls may succeed or time out depending on offline CI; structure + redaction must always hold)
            const snapshot = await handler({}, { forceRefresh: false });
            expect(snapshot).toBeDefined();
            expect(snapshot.checkedAt).toBeTruthy();
            expect(['healthy', 'degraded', 'unavailable']).toContain(snapshot.overallState);
            expect(snapshot.services.database.name).toBe('Main Business Database');
            expect(snapshot.services.storage.name).toBe('Storage Service');
            expect(snapshot.services.portal.name).toBe('Staff Portal Website');
            expect(snapshot.services.website.name).toBe('Company Website');

            const serialized = JSON.stringify(snapshot);
            expect(serialized).not.toContain('100.88.85.6');
            expect(serialized).not.toContain('192.168.1.14');
            expect(serialized).not.toContain('cf-super-secret-value');
            expect(serialized).not.toContain('validSig');
            expect(serialized).not.toContain('AIza-secret-test-key');
        });

        it('restricts diagnose-image metadata for ordinary users while letting superadmins inspect full diagnostics', async () => {
            const { MediaProtocolService } = await import('../../electron/services/media/MediaProtocolService');
            const spy = vi.spyOn(MediaProtocolService.getInstance(), 'diagnoseImage').mockResolvedValue({
                sourceType: 'nas_storage',
                normalizedSource: 'https://storage.lenas.me/files/test.jpg',
                exists: false,
                loadDurationMs: 25,
                httpStatus: 503,
                failureReason: 'TrueNAS storage timeout',
            } as any);

            const diagHandler = ipcHandlers.get('diagnose-image')!;
            SessionManager.setSession({ id: 12, username: 'sales1', role: 'salesman', permissions: {} });
            const nonSuperDiag = await diagHandler({}, 'test.jpg');
            expect(nonSuperDiag).toEqual({ exists: false, restricted: true });
            expect(nonSuperDiag.normalizedSource).toBeUndefined();
            expect(nonSuperDiag.failureReason).toBeUndefined();

            SessionManager.setSession({ id: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: {} });
            const superDiag = await diagHandler({}, 'test.jpg');
            expect(superDiag.normalizedSource).toContain('storage.lenas.me');
            spy.mockRestore();
        });

        it('returns friendly non-technical login errors on gateway, JWT, and network failures', async () => {
            const authHandler = ipcHandlers.get('authenticate-user')!;

            rpcMock.mockResolvedValueOnce({ data: null, error: { code: 'CF_ACCESS_DENIED', message: 'Cloudflare Access denied' } });
            const cfRes = await authHandler({}, { username: 'sales1', password: 'AnyPassword123' });
            expect(cfRes.success).toBe(false);
            expect(cfRes.error).toBe(FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE);
            expect(cfRes.error).not.toMatch(/TrueNAS|Cloudflare|db\.lenas\.me|JWT|PostgREST/i);

            rpcMock.mockResolvedValueOnce({ data: null, error: { code: 'PGRST301', message: 'PGRST301 JWT expired' } });
            const jwtRes = await authHandler({}, { username: 'sales1', password: 'AnyPassword123' });
            expect(jwtRes.success).toBe(false);
            expect(jwtRes.error).toBe(FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE);
            expect(jwtRes.error).not.toMatch(/TrueNAS|JWT|PostgREST/i);
        });

        it('redacts technical database exceptions thrown by ordinary business handlers for non-superadmins', async () => {
            const createGroupHandler = ipcHandlers.get('create-group')!;
            SessionManager.setSession({ id: 15, username: 'staff_admin', role: 'admin', permissions: {} });
            await expect(createGroupHandler({}, { name: 'Furniture', nature: 'Assets' })).rejects.toThrow(
                FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE,
            );
        });
    });

    describe('3. Desktop UI & Background Engine Policy Verification', () => {
        it('removes technical infrastructure banners and setup modals from Login.tsx and SetupScreen.tsx', () => {
            const loginSrc = fs.readFileSync(path.join(repoRoot, 'src', 'pages', 'Auth', 'Login.tsx'), 'utf8');
            const setupSrc = fs.readFileSync(path.join(repoRoot, 'src', 'pages', 'Auth', 'SetupScreen.tsx'), 'utf8');
            const appSrc = fs.readFileSync(path.join(repoRoot, 'src', 'App.tsx'), 'utf8');

            expect(loginSrc).not.toMatch(/TrueNAS|Database Connected|NAS JWT|Workstation TrueNAS Setup|Server Connection Diagnostics|db\.lenas\.me|100\.88\.85\.6/);
            expect(setupSrc).not.toMatch(/initialize your server connection/i);
            expect(appSrc).toContain("user_role') || '').trim().toLowerCase() === 'superadmin'");
        });

        it('restricts Desktop Settings Database Status and Diagnostics strictly to authenticated superadmins without easter-egg bypasses', () => {
            const settingsSrc = fs.readFileSync(path.join(repoRoot, 'src', 'pages', 'Settings', 'Settings.tsx'), 'utf8');
            const diagSrc = fs.readFileSync(path.join(repoRoot, 'src', 'pages', 'Settings', 'DiagnosticsTab.tsx'), 'utf8');

            expect(settingsSrc).toContain("{ id: 'database_api',       label: 'Database Status',     icon: <Database size={18} />, superadminOnly: true }");
            expect(settingsSrc).toContain("{ id: 'diagnostics',        label: 'System Diagnostics',  icon: <AlertTriangle size={18} />, superadminOnly: true }");
            expect(settingsSrc).toContain("{activeTab === 'database_api' && isSuperadmin() && (");
            expect(settingsSrc).toContain('getSuperadminDatabaseStatus');
            expect(settingsSrc).not.toMatch(/adminUnlocked|showAdminUnlock|TrueNAS Server Configuration|Supabase connection health|TrueNAS connection recovery alerts/i);

            expect(diagSrc).toContain("const isAdminOrSuper = userRole === 'superadmin';");
            expect(diagSrc).toContain('if (!isAdminOrSuper) {\n        return null;\n    }');
            expect(diagSrc).not.toContain('Supabase Cloud');
        });

        it('gates background renderer broadcasts and native health notifications to superadmin sessions only', () => {
            const files = [
                'electron/services/DatabaseFailoverEngine.ts',
                'electron/services/health/ConsolidatedHealthEngine.ts',
                'electron/services/outbox/DurableOutboxService.ts',
                'electron/services/media/DurableUploadService.ts',
                'electron/services/make/NASConnectionManager.ts',
                'electron/services/WindowsNotificationService.ts',
            ];
            for (const rel of files) {
                const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
                expect(src, `${rel} must check superadmin session before pushing status/alerts`).toContain('isSuperadminSession');
            }
        });
    });

    describe('4. WordPress Portal Strict Technical Visibility Policy Verification', () => {
        it('restricts REST system-status and sync-check in wordpress-plugin/le-make-sales-portal to superadmin only and cleans ordinary UI text', () => {
            const wpRoot = path.join(monorepoRoot, 'wordpress-plugin', 'le-make-sales-portal');
            const apiSrc = fs.readFileSync(path.join(wpRoot, 'includes', 'class-api-controller.php'), 'utf8');
            const tplSrc = fs.readFileSync(path.join(wpRoot, 'templates', 'sales-portal-template.php'), 'utf8');
            const jsSrc = fs.readFileSync(path.join(wpRoot, 'assets', 'js', 'portal.js'), 'utf8');

            const sysIdx = apiSrc.indexOf("'/system-status'");
            const syncIdx = apiSrc.indexOf("'/sync-check'");
            expect(sysIdx).toBeGreaterThan(-1);
            expect(syncIdx).toBeGreaterThan(-1);
            expect(apiSrc.slice(sysIdx, sysIdx + 240)).toContain('check_superadmin_permission');
            expect(apiSrc.slice(syncIdx, syncIdx + 240)).toContain('check_superadmin_permission');
            expect(apiSrc).toContain("function check_superadmin_permission()");

            const getSysStart = apiSrc.indexOf('public function get_system_status()');
            const getSysEnd = apiSrc.indexOf('public function sync_check()', getSysStart);
            const getSysBody = apiSrc.slice(getSysStart, getSysEnd);
            expect(getSysBody).toContain('if (!$this->check_superadmin_permission())');
            expect(getSysBody).not.toContain("'active_url'");

            expect(tplSrc).not.toContain('Connecting to LE-SOFT Production Database');
            expect(tplSrc).toContain('Loading workspace...');
            expect(jsSrc).not.toContain('Offline Mode Active');
            expect(jsSrc).toContain('isSuperadmin');
        });
    });

    describe('5. Local Dev Provisioning & Testing Release Safety Guards', () => {
        it('keeps local dev superadmin credentials out of git and configures prerelease isolation', () => {
            const gitignoreSrc = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
            const seedSrc = fs.readFileSync(path.join(repoRoot, 'database', 'dev', '999_local_dev_seed.sql'), 'utf8');
            const mainSrc = fs.readFileSync(path.join(repoRoot, 'electron', 'main.ts'), 'utf8');
            const devPgSrc = fs.readFileSync(path.join(repoRoot, 'scripts', 'dev-postgrest.cjs'), 'utf8');

            expect(gitignoreSrc).toContain('.dev-credentials.local');
            expect(seedSrc).toContain("'Dev Superadmin Group'");
            expect(seedSrc).not.toContain('DevSup!');
            expect(devPgSrc).toContain('function ensureDevAccounts()');
            expect(mainSrc).toContain('autoUpdater.allowPrerelease = isPrereleaseVersion(app.getVersion())');
        });
    });
});
