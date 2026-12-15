import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import { SessionManager } from '../../electron/session-manager';

const ipcHandlers = new Map<string, Function>();
const fromMock = vi.fn();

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
        isPackaged: false,
        getName: vi.fn().mockReturnValue('LE-SOFT'),
        getVersion: vi.fn().mockReturnValue('1.9.3-test.2'),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
        showMessageBox: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => {
    const client = {
        from: (...args: any[]) => fromMock(...args),
        rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    return {
        default: client,
        supabase: client,
        supabaseAdmin: null,
        nasClient: client,
        isNasOnline: false,
        decryptEmbeddedCredentials: vi.fn(),
        bootstrapPublicClientConfig: vi.fn(() => false),
        reinitSupabaseClients: vi.fn(),
        getNasStorageUrl: vi.fn(),
        getNasStorageCandidates: vi.fn(() => []),
        getCfAccessHeaders: vi.fn(() => ({})),
        getNasStorageAuthHeaders: vi.fn(() => ({})),
        loadConfig: vi.fn(() => ({})),
        saveSupabaseConfig: vi.fn(),
        getDbClients: vi.fn(() => ({ nas: client, supabase: null, active: client })),
        getNasJwtDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated' })),
        ensureNasReadyForAuth: vi.fn(),
        failoverEngine: { getStatus: vi.fn(() => ({ activeNasUrl: 'http://127.0.0.1:3001' })) },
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
    saveSession: vi.fn(),
    loadSession: vi.fn().mockResolvedValue(null),
    clearSession: vi.fn(),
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

function buildPermissionChain(resolver: (ops: any) => Promise<{ data: any; error: any }>) {
    const ops: any = { action: null, payload: null, orders: [], eqs: [] };
    const chain: any = {
        select: vi.fn(() => chain),
        insert: vi.fn((payload: any) => {
            ops.action = 'insert';
            ops.payload = payload;
            return chain;
        }),
        update: vi.fn((payload: any) => {
            ops.action = 'update';
            ops.payload = payload;
            return chain;
        }),
        delete: vi.fn(() => {
            ops.action = 'delete';
            return chain;
        }),
        eq: vi.fn((col: string, val: any) => {
            ops.eqs.push([col, val]);
            return chain;
        }),
        order: vi.fn((col: string) => {
            ops.orders.push(col);
            if (ops.action === null && col === 'feature_name') {
                return resolver(ops);
            }
            return chain;
        }),
        single: vi.fn(() => resolver(ops)),
        then: (resolve: any, reject: any) => resolver(ops).then(resolve, reject),
    };
    return chain;
}

describe('permission_levels IPC workflow_key handling and role boundaries', () => {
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
    });

    it('rejects unauthenticated callers on get-permission-levels and all write handlers', async () => {
        await expect(ipcHandlers.get('get-permission-levels')!({})).rejects.toThrow(/Authentication/i);
        await expect(ipcHandlers.get('create-permission-level')!({}, { feature_name: 'X', feature_key: 'x' })).rejects.toThrow(/Authentication/i);
        await expect(ipcHandlers.get('update-permission-level')!({}, { id: 1, approver_role: 'admin' })).rejects.toThrow(/Authentication/i);
        await expect(ipcHandlers.get('delete-permission-level')!({}, 1)).rejects.toThrow(/Authentication/i);
    });

    it('queries and maps workflow_key and approver name for superadmin and non-superadmin roles while restricting mutations to admin/superadmin', async () => {
        fromMock.mockImplementation((table: string) => {
            expect(table).toBe('permission_levels');
            return buildPermissionChain(async (ops) => {
                if (ops.action === null) {
                    return {
                        data: [
                            {
                                id: 10,
                                feature_name: 'PR Store Head Approval',
                                feature_key: 'purchase_requisition_store_head',
                                workflow_key: 'purchase_requisition',
                                workflow_step: 1,
                                approver_role: 'manager',
                                approver: { full_name: 'Approver User', username: 'approver1' },
                            },
                        ],
                        error: null,
                    };
                }
                if (ops.action === 'insert') {
                    return { data: { id: 55 }, error: null };
                }
                return { data: null, error: null };
            });
        });

        // Superadmin can read and write
        SessionManager.setSession({ id: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: {} });
        const superRows = await ipcHandlers.get('get-permission-levels')!({});
        expect(superRows).toHaveLength(1);
        expect(superRows[0].workflow_key).toBe('purchase_requisition');
        expect(superRows[0].workflow_step).toBe(1);
        expect(superRows[0].approver_user_name).toBe('Approver User');

        const created = await ipcHandlers.get('create-permission-level')!({}, {
            feature_name: 'PR Audit',
            feature_key: 'purchase_requisition_audit_review',
            approver_role: 'manager',
            workflow_key: 'purchase_requisition',
            workflow_step: 3,
            unexpected_column: 'should_not_pass',
        });
        expect(created).toEqual({ success: true, id: 55 });
        const insertedPayload = fromMock.mock.results[1].value.insert.mock.calls[0][0];
        expect(insertedPayload).not.toHaveProperty('unexpected_column');
        expect(insertedPayload.workflow_key).toBe('purchase_requisition');
        expect(insertedPayload.workflow_step).toBe(3);

        // Non-superadmin (salesman) can read safely (no 42703) but cannot mutate
        SessionManager.setSession({ id: 12, username: 'dev_sales', role: 'salesman', permissions: { read_make: true } });
        const salesRows = await ipcHandlers.get('get-permission-levels')!({});
        expect(salesRows).toHaveLength(1);
        await expect(
            ipcHandlers.get('create-permission-level')!({}, { feature_name: 'Y', feature_key: 'y' })
        ).rejects.toThrow(/Unauthorized/i);
        await expect(
            ipcHandlers.get('update-permission-level')!({}, { id: 10, approver_role: 'salesman' })
        ).rejects.toThrow(/Unauthorized/i);
        await expect(
            ipcHandlers.get('delete-permission-level')!({}, 10)
        ).rejects.toThrow(/Unauthorized/i);
    });

    it('falls back cleanly when an un-migrated external DB returns SQLSTATE 42703 for workflow_key', async () => {
        SessionManager.setSession({ id: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: {} });

        fromMock.mockImplementation(() => buildPermissionChain(async (ops) => {
            if (ops.action === null && ops.orders.includes('workflow_key')) {
                return {
                    data: null,
                    error: { code: '42703', message: 'column permission_levels.workflow_key does not exist' },
                };
            }
            if (ops.action === null) {
                return {
                    data: [{ id: 1, feature_name: 'Damaged Goods', feature_key: 'read_damaged_goods', approver: null }],
                    error: null,
                };
            }
            if (ops.action === 'insert' && 'workflow_key' in ops.payload) {
                return {
                    data: null,
                    error: { code: '42703', message: 'column "workflow_key" of relation "permission_levels" does not exist' },
                };
            }
            return { data: { id: 99 }, error: null };
        }));

        const rows = await ipcHandlers.get('get-permission-levels')!({});
        expect(rows).toEqual([
            {
                id: 1,
                feature_name: 'Damaged Goods',
                feature_key: 'read_damaged_goods',
                approver: null,
                workflow_key: null,
                workflow_step: null,
                approver_user_name: null,
            },
        ]);

        const created = await ipcHandlers.get('create-permission-level')!({}, {
            feature_name: 'Fallback Rule',
            feature_key: 'fallback_rule',
            workflow_key: 'purchase_requisition',
            workflow_step: 1,
        });
        expect(created).toEqual({ success: true, id: 99 });
    });
});
