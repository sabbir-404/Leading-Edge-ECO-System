import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import crypto from 'crypto';
import { SessionManager } from '../../electron/session-manager';
import { encryptField, _setKeysForTesting, clearEncryptionKey } from '../../electron/field-encryption';

const ipcHandlers = new Map<string, (...args: any[]) => Promise<any>>();
const capturedQuotationQueries: Array<{ selectCols: string | null; eqFilters: Array<[string, any]> }> = [];

let mockQuotationsError: { code: string; message: string } | null = null;
let mockQuotationsRows: any[] = [];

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
        getPath: vi.fn(() => process.cwd()),
        isPackaged: false,
        getName: vi.fn().mockReturnValue('LE-SOFT'),
        getVersion: vi.fn().mockReturnValue('1.9.2'),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
        showMessageBox: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => {
    const createBuilder = (table: string) => {
        let selectCols: string | null = null;
        const eqFilters: Array<[string, any]> = [];

        const runSelect = async (singleMode: 'none' | 'maybeSingle' | 'single') => {
            if (table === 'quotations') {
                capturedQuotationQueries.push({ selectCols, eqFilters: [...eqFilters] });
                if (mockQuotationsError) {
                    return { data: null, error: mockQuotationsError };
                }
                return { data: mockQuotationsRows.map((r) => ({ ...r })), error: null };
            }
            if (table === 'billing_customers') {
                const cust = {
                    id: 77,
                    name: 'Tariq Mahmud',
                    phone: '01799001122',
                    email: 'tariq@client.local',
                    address: 'Banani, Dhaka',
                };
                return singleMode === 'maybeSingle' || singleMode === 'single'
                    ? { data: cust, error: null }
                    : { data: [cust], error: null };
            }
            if (singleMode === 'maybeSingle' || singleMode === 'single') {
                return { data: null, error: null };
            }
            return { data: [], error: null };
        };

        const builder: any = {
            select: vi.fn((cols: string) => { selectCols = cols; return builder; }),
            eq: vi.fn((col: string, val: any) => { eqFilters.push([col, val]); return builder; }),
            or: vi.fn(() => builder),
            order: vi.fn(() => builder),
            limit: vi.fn(() => builder),
            single: vi.fn(() => runSelect('single')),
            maybeSingle: vi.fn(() => runSelect('maybeSingle')),
            then: (resolve: (val: any) => any, reject?: (err: any) => any) => runSelect('none').then(resolve, reject),
        };
        return builder;
    };

    const clientMock = {
        from: vi.fn((table: string) => createBuilder(table)),
        rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
        auth: {
            getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
            signOut: vi.fn().mockResolvedValue({ error: null }),
        },
    };

    return {
        default: clientMock,
        supabase: clientMock,
        supabaseClient: clientMock,
        nasClient: clientMock,
        isNasOnline: vi.fn().mockReturnValue(true),
        decryptEmbeddedCredentials: vi.fn(),
        bootstrapPublicClientConfig: vi.fn(),
        reinitSupabaseClients: vi.fn(),
        getNasStorageUrl: vi.fn(),
        getNasStorageCandidates: vi.fn().mockReturnValue([]),
        getCfAccessHeaders: vi.fn().mockReturnValue({}),
        getNasStorageAuthHeaders: vi.fn().mockReturnValue({}),
        loadConfig: vi.fn().mockReturnValue({}),
        saveSupabaseConfig: vi.fn(),
        getDbClients: vi.fn().mockReturnValue({ nas: clientMock, supabase: clientMock }),
        getNasJwtDiagnostics: vi.fn().mockReturnValue({ status: 'missing' }),
    };
});

vi.mock('../../electron/device-monitor', () => ({
    getConnectedDevices: vi.fn().mockReturnValue([]),
    setBackupNode: vi.fn(),
    registerDevice: vi.fn(),
    DEVICE_ID: 'dev-test-1',
}));

vi.mock('../../electron/license-manager', () => ({
    verifyLicense: vi.fn().mockReturnValue({ valid: true }),
    isLicensed: vi.fn().mockReturnValue({ valid: true }),
}));

describe('P1-DT-3: get-customer-ledger-detail Quotations Schema Parity', () => {
    beforeAll(async () => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: (...args: any[]) => Promise<any>) => {
            ipcHandlers.set(channel, listener);
        });
        const { registerHandlers } = await import('../../electron/ipc-handlers');
        registerHandlers();
    }, 30000);

    beforeEach(() => {
        capturedQuotationQueries.length = 0;
        mockQuotationsError = null;
        mockQuotationsRows = [];
        SessionManager.setSession({
            id: 1,
            username: 'admin',
            full_name: 'Admin User',
            role: 'admin',
            permissions: {},
        });
        _setKeysForTesting(crypto.randomBytes(32));
    });

    it('queries real public.quotations columns without customer_id/quotation_number and matches plaintext + encrypted rows', async () => {
        mockQuotationsRows = [
            {
                id: 11,
                quote_number: 'LE-QT-2026-011',
                quote_date: '2026-11-25',
                valid_until: '2026-12-25',
                company_name: 'Plain Mirror Co',
                customer_name: 'Tariq Mahmud',
                customer_mobile: '+8801799001122',
                customer_email: 'tariq@client.local',
                grand_total: 42000,
                status: 'Sent',
                created_at: '2026-11-25T10:00:00Z',
            },
            {
                id: 12,
                quote_number: 'LE-QT-2026-012',
                quote_date: '2026-11-26',
                valid_until: '2026-12-26',
                company_name: encryptField('Desktop Encrypted Co'),
                customer_name: 'Tariq Mahmud',
                customer_mobile: encryptField('01799001122'),
                customer_email: encryptField('tariq@client.local'),
                grand_total: 55000,
                status: 'Draft',
                created_at: '2026-11-26T10:00:00Z',
            },
            {
                id: 13,
                quote_number: 'LE-QT-2026-999',
                quote_date: '2026-11-26',
                valid_until: '2026-12-26',
                company_name: 'Unrelated Client Co',
                customer_name: 'Other Person',
                customer_mobile: '01811111111',
                customer_email: 'other@client.local',
                grand_total: 99000,
                status: 'Draft',
                created_at: '2026-11-26T11:00:00Z',
            },
        ];

        const handler = ipcHandlers.get('get-customer-ledger-detail');
        expect(handler).toBeDefined();

        const res = await handler!({}, 77);
        expect(res).not.toBeNull();
        expect(capturedQuotationQueries.length).toBe(1);
        expect(capturedQuotationQueries[0].selectCols).toContain('quote_number');
        expect(capturedQuotationQueries[0].selectCols).not.toContain('quotation_number');
        expect(capturedQuotationQueries[0].eqFilters.some(([col]) => col === 'customer_id')).toBe(false);

        expect(res.quotations.map((q: any) => q.quote_number)).toEqual(['LE-QT-2026-011', 'LE-QT-2026-012']);
        expect(res.quotations[0].quotation_number).toBe('LE-QT-2026-011');
        expect(res.quotations[1].company_name).toBe('Desktop Encrypted Co');

        clearEncryptionKey();
    });

    it('gracefully returns empty quotations array when quotations query returns an error', async () => {
        mockQuotationsError = { code: '42501', message: 'permission denied' };
        const handler = ipcHandlers.get('get-customer-ledger-detail');
        const res = await handler!({}, 77);
        expect(res).not.toBeNull();
        expect(res.quotations).toEqual([]);
        clearEncryptionKey();
    });
});
