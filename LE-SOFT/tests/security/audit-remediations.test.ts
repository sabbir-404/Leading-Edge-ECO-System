import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ipcMain } from 'electron';

const ipcHandlers = new Map<string, (...args: any[]) => Promise<any>>();
const tableCalls: Array<{ table: string; op: string; payload?: any; filters: Array<[string, string, any]> }> = [];
const mockResponses: Record<string, any> = {};

vi.mock('electron', () => ({
    ipcMain: {
        handle: vi.fn((channel: string, listener: (...args: any[]) => Promise<any>) => {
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
        getPath: vi.fn(() => os.tmpdir()),
        getAppPath: vi.fn(() => process.cwd()),
        isPackaged: false,
        getName: vi.fn(() => 'LE-SOFT'),
        getVersion: vi.fn(() => '1.9.3-test.3'),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
        showMessageBox: vi.fn(),
    },
    net: {
        fetch: vi.fn(async () => new Response('ok', { status: 200 })),
    },
    protocol: {
        handle: vi.fn(),
        registerSchemesAsPrivileged: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => {
    const createBuilder = (table: string) => {
        let currentOp = 'select';
        let currentPayload: any;
        const filters: Array<[string, string, any]> = [];

        const record = () => {
            tableCalls.push({ table, op: currentOp, payload: currentPayload, filters: [...filters] });
        };

        const resolveValue = () => {
            if (typeof mockResponses[table] === 'function') {
                return mockResponses[table](currentOp, filters, currentPayload);
            }
            if (mockResponses[table] !== undefined) {
                return mockResponses[table];
            }
            return { data: null, error: null };
        };

        const builder: any = {
            select: vi.fn(() => builder),
            insert: vi.fn((payload: any) => {
                currentOp = 'insert';
                currentPayload = payload;
                record();
                return builder;
            }),
            update: vi.fn((payload: any) => {
                currentOp = 'update';
                currentPayload = payload;
                record();
                return builder;
            }),
            upsert: vi.fn((payload: any) => {
                currentOp = 'upsert';
                currentPayload = payload;
                record();
                return builder;
            }),
            delete: vi.fn(() => {
                currentOp = 'delete';
                record();
                return builder;
            }),
            eq: vi.fn((col: string, val: any) => {
                filters.push(['eq', col, val]);
                if (tableCalls.length && tableCalls[tableCalls.length - 1].table === table && tableCalls[tableCalls.length - 1].op === currentOp) {
                    tableCalls[tableCalls.length - 1].filters.push(['eq', col, val]);
                }
                return builder;
            }),
            or: vi.fn((expr: string) => {
                filters.push(['or', 'or', expr]);
                if (tableCalls.length && tableCalls[tableCalls.length - 1].table === table && tableCalls[tableCalls.length - 1].op === currentOp) {
                    tableCalls[tableCalls.length - 1].filters.push(['or', 'or', expr]);
                }
                return builder;
            }),
            in: vi.fn((col: string, val: any) => {
                filters.push(['in', col, val]);
                return builder;
            }),
            is: vi.fn((col: string, val: any) => {
                filters.push(['is', col, val]);
                return builder;
            }),
            order: vi.fn(() => builder),
            limit: vi.fn(() => builder),
            range: vi.fn(() => builder),
            single: vi.fn(async () => resolveValue()),
            maybeSingle: vi.fn(async () => resolveValue()),
            then: (resolve: any, reject: any) => Promise.resolve(resolveValue()).then(resolve, reject),
        };
        return builder;
    };

    const client = {
        from: vi.fn((table: string) => createBuilder(table)),
        rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    return {
        default: client,
        supabase: client,
        supabaseAdmin: null,
        nasClient: client,
        isNasOnline: true,
        decryptEmbeddedCredentials: vi.fn(),
        bootstrapPublicClientConfig: vi.fn(() => false),
        reinitSupabaseClients: vi.fn(),
        getNasStorageUrl: vi.fn(() => 'http://127.0.0.1:3011'),
        getNasStorageCandidates: vi.fn(() => ['http://127.0.0.1:3011']),
        getCfAccessHeaders: vi.fn(() => ({})),
        getNasStorageAuthHeaders: vi.fn(() => ({})),
        loadConfig: vi.fn(() => ({})),
        saveSupabaseConfig: vi.fn(),
        getDbClients: vi.fn(() => ({ nas: client, supabase: null, active: client })),
        getNasJwtDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated' })),
        ensureNasReadyForAuth: vi.fn(),
        failoverEngine: {
            getActiveClient: vi.fn(() => client),
            getStatus: vi.fn(() => ({ activeNasUrl: 'http://127.0.0.1:3011' })),
            executeRead: vi.fn(async (fn: any) => ({ ...(await fn(client)), databaseUsed: 'NAS' })),
            executeWrite: vi.fn(async (fn: any) => fn(client)),
        },
    };
});

import { SessionManager } from '../../electron/session-manager';
import { encryptObjectPartial, _setKeysForTesting, clearEncryptionKey } from '../../electron/field-encryption';
import { defineAbilityFor } from '../../src/security/ability';
import { isKnownProductionEndpoint } from '../../electron/runtime-environment';
import { MediaProtocolService } from '../../electron/services/media/MediaProtocolService';
import { registerHandlers } from '../../electron/ipc-handlers';

describe('LE-SOFT v1.9.3-test.3 — Security, Media, RBAC & IPC Audit Remediations', () => {
    beforeAll(() => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: (...args: any[]) => Promise<any>) => {
            ipcHandlers.set(channel, listener);
        });
        registerHandlers();
    });

    beforeEach(() => {
        tableCalls.length = 0;
        for (const key of Object.keys(mockResponses)) delete mockResponses[key];
        SessionManager.clearSession();
        _setKeysForTesting(crypto.randomBytes(32));
    });

    it('handles null/undefined safely in encryptObjectPartial', () => {
        expect(encryptObjectPartial(null as any)).toBeNull();
        expect(encryptObjectPartial(undefined as any)).toBeUndefined();
    });

    it('enforces fail-closed CASL ability when role is empty or "undefined"', () => {
        const emptyAbility = defineAbilityFor('');
        expect(emptyAbility.can('manage', 'all')).toBe(false);
        expect(emptyAbility.can('read', 'Product')).toBe(false);

        const undefinedAbility = defineAbilityFor('undefined');
        expect(undefinedAbility.can('manage', 'all')).toBe(false);
        expect(undefinedAbility.can('read', 'Product')).toBe(false);

        const adminAbility = defineAbilityFor('admin');
        expect(adminAbility.can('manage', 'all')).toBe(true);
    });

    it('recognizes auth.lenas.me as a production endpoint', () => {
        expect(isKnownProductionEndpoint('https://auth.lenas.me/api/workstation/enroll')).toBe(true);
    });

    it('blocks traversal/null bytes/SSRF in MediaProtocolService and redacts POSIX /Users/<name> paths', async () => {
        const media = MediaProtocolService.getInstance();

        const traversalRes = await media.handleRemoteMedia(new URL('app-media://nas/..%2F..%2Fetc%2Fpasswd'));
        expect(traversalRes.status).toBe(403);

        const ssrfLocal = await media.handleRemoteMedia(new URL('app-media://remote?url=http://127.0.0.1:8085/health'));
        expect(ssrfLocal.status).toBe(403);

        const ssrfMeta = await media.handleRemoteMedia(new URL('app-media://remote?url=http://169.254.169.254/latest/meta-data/'));
        expect(ssrfMeta.status).toBe(403);

        const tmpFile = path.join(os.tmpdir(), `lesoft_media_test_${Date.now()}.png`);
        fs.writeFileSync(tmpFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        try {
            media.addApprovedRoot(os.tmpdir());
            const grant = media.grantLocalMediaAccess(`file://${tmpFile}`, 1);
            expect(grant.url).toContain('app-media://grant/');
        } finally {
            fs.unlinkSync(tmpFile);
            media.removeApprovedRoot(os.tmpdir());
        }

        const posixDiag = await media.diagnoseImage('/Users/alice/Private/chair.png');
        expect(posixDiag.normalizedSource.replace(/\\/g, '/')).toContain('/Users/[USER]/Private/chair.png');
        expect(posixDiag.normalizedSource).not.toContain('alice');
    });

    it('fails closed in requireSession when operator session has expired', async () => {
        SessionManager.setSession({
            id: 9,
            username: 'sabbirsuperadmin',
            full_name: 'Sabbir Superadmin',
            role: 'superadmin',
            permissions: {},
        });
        SessionManager.setOperatorSessionExpiresAt('2020-01-01T00:00:00.000Z');

        const handler = ipcHandlers.get('get-voucher-types')!;
        await expect(handler({})).rejects.toThrow(/Unauthorized: Session expired/i);
        expect(SessionManager.getSession()).toBeNull();
    });

    it('rejects unauthenticated get-purchase-requisition-by-id and closes auditor/sales RBAC bypasses', async () => {
        SessionManager.clearSession();
        const getPrById = ipcHandlers.get('get-purchase-requisition-by-id')!;
        await expect(getPrById({}, 'req-1')).rejects.toThrow(/Unauthorized: Authentication required/i);

        // Auditor must be blocked from mutators, payroll, user groups, PR completion, and product purchase history
        SessionManager.setSession({
            id: 30,
            username: 'auditor1',
            full_name: 'Auditor One',
            role: 'auditor',
            permissions: {},
        });
        await expect(ipcHandlers.get('create-bill')!({}, { grand_total: 100 })).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('add-customer-payment')!({}, { customer_id: 1, amount: 50 })).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('hrm-get-payroll')!({}, { month: 'Dec', year: 2026 })).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('get-user-groups')!({})).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('complete-purchase-requisition')!({}, 'req-1')).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('make-get-product-purchase-history')!({}, 1)).rejects.toThrow(/Forbidden/i);

        // Salesperson without accounts/HRM/customer access must be blocked
        SessionManager.setSession({
            id: 31,
            username: 'sales1',
            full_name: 'Sales One',
            role: 'salesperson',
            permissions: {},
        });
        await expect(ipcHandlers.get('get-vouchers')!({})).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('report-profit-and-loss')!({})).rejects.toThrow(/Unauthorized/i);
        await expect(ipcHandlers.get('hrm-get-employees')!({})).rejects.toThrow(/Unauthorized/i);

        mockResponses['billing_customers'] = { data: { id: 99, name: 'Private Client', created_by: 'other_user' }, error: null };
        mockResponses['bills'] = { data: [{ id: 1, invoice_number: 'INV-1', grand_total: 500, billed_by: 'other_user' }], error: null };
        mockResponses['make_orders'] = { data: [{ id: 10, salesman_id: 999 }], error: null };
        await expect(ipcHandlers.get('get-customer-ledger-detail')!({}, 99)).rejects.toThrow(/Unauthorized/i);
    });

    it('validates damaged-goods inputs & transitions, forces leave Pending status, scopes notifications, and encrypts bill audits before mutation', async () => {
        SessionManager.setSession({
            id: 1,
            username: 'admin1',
            full_name: 'Admin One',
            role: 'admin',
            permissions: {},
        });

        await expect(ipcHandlers.get('create-damaged-goods')!({}, { productId: 1, quantity: Number.NaN })).rejects.toThrow(/valid positive damaged quantity/i);
        await expect(ipcHandlers.get('create-damaged-goods')!({}, { productId: 1, quantity: -2 })).rejects.toThrow(/valid positive damaged quantity/i);

        mockResponses['damaged_goods'] = { data: { id: 5, product_id: 1, quantity: 2, status: 'REPAIRED' }, error: null };
        await expect(ipcHandlers.get('update-damaged-goods-status')!({}, 5, 'IN_REPAIR')).rejects.toThrow(/Invalid damaged goods transition/i);

        mockResponses['hrm_leaves'] = { data: { id: 11 }, error: null };
        await ipcHandlers.get('hrm-request-leave')!({}, {
            employee_id: 4,
            start_date: '2026-12-20',
            end_date: '2026-12-21',
            status: 'Approved',
            approved_by: 1,
        });
        const leaveInsert = tableCalls.find((c) => c.table === 'hrm_leaves' && c.op === 'insert');
        expect(leaveInsert?.payload.status).toBe('Pending');
        expect(leaveInsert?.payload.approved_by).toBeUndefined();

        await ipcHandlers.get('clear-all-notifications')!({});
        const notifDelete = tableCalls.find((c) => c.table === 'notifications' && c.op === 'delete');
        expect(notifDelete?.filters).toContainEqual(['eq', 'recipient_id', 1]);
        expect(notifDelete?.filters.some((f) => f[0] === 'or')).toBe(false);

        // update-bill must fail closed BEFORE updating bills table if encryption key is absent and auditRows exist
        clearEncryptionKey();
        mockResponses['bills'] = { data: { id: 44, subtotal: 1000, grand_total: 1000 }, error: null };
        mockResponses['bill_items'] = { data: [], error: null };
        await expect(ipcHandlers.get('update-bill')!({}, {
            bill_id: 44,
            subtotal: 1200,
            discount_total: 0,
            grand_total: 1200,
            items: [],
        })).rejects.toThrow(/Encryption key/i);
        const billsUpdate = tableCalls.find((c) => c.table === 'bills' && c.op === 'update');
        expect(billsUpdate).toBeUndefined();
    });
});
