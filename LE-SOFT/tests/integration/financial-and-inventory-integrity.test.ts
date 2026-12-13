import { describe, it, expect, vi, beforeEach } from 'vitest';

const hoisted = vi.hoisted(() => {
    const ipcHandlers = new Map<string, (...args: any[]) => any>();
    const enqueueGraphSpy = vi.fn();
    const rpcSpy = vi.fn();
    const tableResponses = new Map<string, any>();
    const deleteOrder: string[] = [];

    const makeBuilder = (table: string) => {
        const state: Record<string, any> = { table, action: 'select', payload: null, eqs: {} };
        const builder: any = {
            select: vi.fn((cols?: string) => { state.selectCols = cols; return builder; }),
            insert: vi.fn((payload: any) => { state.action = 'insert'; state.payload = payload; return builder; }),
            update: vi.fn((payload: any) => { state.action = 'update'; state.payload = payload; return builder; }),
            delete: vi.fn(() => { state.action = 'delete'; deleteOrder.push(`delete:${table}`); return builder; }),
            eq: vi.fn((k: string, v: any) => { state.eqs[k] = v; return builder; }),
            gte: vi.fn(() => builder),
            order: vi.fn(() => builder),
            limit: vi.fn(() => builder),
            maybeSingle: vi.fn(async () => resolve()),
            single: vi.fn(async () => resolve()),
            then: (onFulfilled: any, onRejected: any) => resolve().then(onFulfilled, onRejected),
        };
        const resolve = async () => {
            const key = `${table}:${state.action}`;
            const fn = tableResponses.get(key) || tableResponses.get(table);
            if (typeof fn === 'function') return fn(state);
            if (fn !== undefined) return fn;
            return { data: state.action === 'insert' ? { id: 999 } : [], error: null };
        };
        return builder;
    };

    const mockSupabase: any = {
        from: vi.fn((table: string) => makeBuilder(table)),
        rpc: rpcSpy,
    };

    return { ipcHandlers, enqueueGraphSpy, rpcSpy, tableResponses, deleteOrder, mockSupabase };
});

vi.mock('electron', () => ({
    app: {
        getPath: vi.fn(() => '/tmp/lesoft-fin-integrity-test'),
        getVersion: vi.fn(() => '1.9.2'),
        isPackaged: false,
    },
    ipcMain: {
        handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
            hoisted.ipcHandlers.set(channel, handler);
        }),
        on: vi.fn(),
    },
    BrowserWindow: { getAllWindows: vi.fn(() => []) },
    dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
    shell: { openExternal: vi.fn(), openPath: vi.fn() },
    safeStorage: { isEncryptionAvailable: vi.fn(() => false) },
}));

vi.mock('../../electron/supabase', () => ({
    default: hoisted.mockSupabase,
    supabase: hoisted.mockSupabase,
    nasClient: hoisted.mockSupabase,
    supabaseAdmin: null,
    loadConfig: vi.fn(() => ({ nasUrl: 'http://127.0.0.1:3001' })),
    saveSupabaseConfig: vi.fn(),
    reinitSupabaseClients: vi.fn(),
    getDbClients: vi.fn(() => ({ nas: hoisted.mockSupabase, supabase: null, active: hoisted.mockSupabase })),
    failoverEngine: {
        getStatus: vi.fn(() => ({ activeTarget: 'nas', isNasReachable: true, circuitState: 'healthy' })),
        executeRead: vi.fn(),
        executeWrite: vi.fn(),
    },
    getNasStorageCandidates: vi.fn(() => ['http://127.0.0.1:8081']),
    getCfAccessHeaders: vi.fn(() => ({})),
    getNasStorageAuthHeaders: vi.fn(() => ({})),
    getNasJwtDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated', expiresAtIso: null, detail: 'ok' })),
    getConfigMigrationDiagnostics: vi.fn(() => ({ status: 'canonical', source: 'canonical', conflictingCandidateCount: 0, detail: 'ok' })),
    getStorageAuthDiagnostics: vi.fn(() => ({ status: 'valid', role: 'nas_authenticated', expiresAtIso: null, detail: 'ok' })),
    isApprovedCloudflareTunnelUrl: vi.fn(() => false),
    isApprovedCloudflareDbTunnelUrl: vi.fn(() => false),
    bootstrapPublicClientConfig: vi.fn(() => false),
    hasSupabaseConfig: vi.fn(() => true),
}));

vi.mock('../../electron/write-queue', () => ({
    enqueue: vi.fn(),
    enqueueBatch: vi.fn(),
    enqueueGraph: hoisted.enqueueGraphSpy,
    flush: vi.fn(),
    getPendingCount: vi.fn(() => 0),
    getFailedCount: vi.fn(() => 0),
}));

vi.mock('../../electron/utils/billingSchema', () => ({
    buildSchemaSafeBillFields: vi.fn(async (_client: any, billData: any) => ({
        subtotal: Number(billData?.subtotal ?? 0),
        discount_total: Number(billData?.discount_total ?? 0),
        grand_total: Number(billData?.grand_total ?? 0),
    })),
}));

vi.mock('../../electron/field-encryption', () => ({
    encryptObject: (o: any) => o,
    decryptObject: (o: any) => o,
    decryptRows: (rows: any[]) => rows,
    encryptRowsAsync: async (rows: any[]) => rows,
    isFieldEncryptionInitialized: () => false,
}));

import { AutomaticPostingEngine } from '../../electron/accounting-engine';
import { DurableOutboxService } from '../../electron/services/outbox/DurableOutboxService';
import { SessionManager } from '../../electron/session-manager';
import { registerHandlers } from '../../electron/ipc-handlers';

registerHandlers();

describe('Phase 8 — Financial, Accounting & Inventory Transaction Integrity', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.tableResponses.clear();
        hoisted.deleteOrder.length = 0;
        SessionManager.setSession({
            id: 1,
            username: 'admin_fin',
            full_name: 'Admin Finance',
            role: 'admin',
            permissions: { alter_bill: true },
        });
    });

    describe('1. AutomaticPostingEngine double-entry validation', () => {
        it('rejects empty, negative, and NaN posting entries', () => {
            expect(AutomaticPostingEngine.validateBalance([]).isBalanced).toBe(false);
            expect(AutomaticPostingEngine.validateBalance([
                { accountId: 1, accountName: 'Cash', debit: -100, credit: 0 },
                { accountId: 2, accountName: 'Sales', debit: 0, credit: -100 },
            ]).isBalanced).toBe(false);
            expect(AutomaticPostingEngine.validateBalance([
                { accountId: 1, accountName: 'Cash', debit: Number.NaN, credit: 0 },
                { accountId: 2, accountName: 'Sales', debit: 0, credit: 0 },
            ]).isBalanced).toBe(false);
        });

        it('validates balanced sales invoice postings accurately to two decimal places', () => {
            const payload = AutomaticPostingEngine.buildSalesPosting({
                invoice_number: 'INV-2026-001',
                subtotal: 199.99,
                discount_total: 10.00,
                vat_amount: 14.25,
                grand_total: 204.24,
                customer_id: 42,
            }, 100, 200, 300, 400);

            const balance = AutomaticPostingEngine.validateBalance(payload.items);
            expect(balance.isBalanced).toBe(true);
            expect(balance.totalDebit).toBe(214.24);
            expect(balance.totalCredit).toBe(214.24);
        });
    });

    describe('2. DurableOutboxService atomic idempotent inventory_decrement', () => {
        it('uses apply_inventory_decrement RPC when available and handles duplicate replay idempotently', async () => {
            const outbox = DurableOutboxService.getInstance();
            const mockClient: any = {
                rpc: vi.fn()
                    .mockResolvedValueOnce({ data: { applied: true, quantity_after: 8 }, error: null })
                    .mockResolvedValueOnce({ data: { applied: false, quantity_after: 8 }, error: null }),
                from: vi.fn(),
            };

            const first = await outbox.executeOnClient(
                mockClient, 'inventory_decrement', 'custom',
                { product_id: 55, quantity: 2, invoice_number: 'INV-55' },
                'id', null, null, 'stock_dec_INV-55_55_0'
            );
            expect(first.success).toBe(true);
            expect(first.affectedRows).toBe(1);
            expect(mockClient.rpc).toHaveBeenCalledWith('apply_inventory_decrement', {
                p_operation_id: 'stock_dec_INV-55_55_0',
                p_product_id: 55,
                p_quantity: 2,
            });
            expect(mockClient.from).not.toHaveBeenCalled();

            // Exact replay after ambiguous acknowledgement must return applied: false -> affectedRows: 0
            const replay = await outbox.executeOnClient(
                mockClient, 'inventory_decrement', 'custom',
                { product_id: 55, quantity: 2, invoice_number: 'INV-55' },
                'id', null, null, 'stock_dec_INV-55_55_0'
            );
            expect(replay.success).toBe(true);
            expect(replay.affectedRows).toBe(0);
        });

        it('ignores invalid non-positive or NaN quantities without mutating inventory', async () => {
            const outbox = DurableOutboxService.getInstance();
            const mockClient: any = { rpc: vi.fn(), from: vi.fn() };
            const resNeg = await outbox.executeOnClient(mockClient, 'inventory_decrement', 'custom', { product_id: 55, quantity: -3 }, 'id', null, null, 'op-neg');
            const resNaN = await outbox.executeOnClient(mockClient, 'inventory_decrement', 'custom', { product_id: 55, quantity: 'bad' }, 'id', null, null, 'op-nan');
            expect(resNeg.affectedRows).toBe(0);
            expect(resNaN.affectedRows).toBe(0);
            expect(mockClient.rpc).not.toHaveBeenCalled();
            expect(mockClient.from).not.toHaveBeenCalled();
        });
    });

    describe('3. create-bill idempotency and quantity validation', () => {
        it('rejects non-positive item quantities and deduplicates repeated client_request_id submissions', async () => {
            const handler = hoisted.ipcHandlers.get('create-bill')!;

            await expect(handler({}, {
                customer_id: 1,
                subtotal: 100,
                grand_total: 100,
                items: [{ product_id: 7, product_name: 'Desk', quantity: -2, price: 50, mrp: 50 }],
            })).rejects.toThrow(/quantity must be a positive number/i);
            expect(hoisted.enqueueGraphSpy).not.toHaveBeenCalled();

            const payload = {
                client_request_id: 'pos-checkout-idem-001',
                customer_id: 1,
                subtotal: 500,
                grand_total: 500,
                items: [{ product_id: 7, product_name: 'Desk', quantity: 2, price: 250, mrp: 250 }],
            };

            const first = await handler({}, payload);
            const second = await handler({}, payload);

            expect(first.success).toBe(true);
            expect(second.success).toBe(true);
            expect(second.deduplicated).toBe(true);
            expect(second.invoice_number).toBe(first.invoice_number);
            // Graph (including inventory_decrement) must only be enqueued ONCE
            expect(hoisted.enqueueGraphSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('4. delete-bill & update-bill transactional stock safety', () => {
        it('delete-bill does NOT restore stock if deleting the bill fails', async () => {
            const handler = hoisted.ipcHandlers.get('delete-bill')!;
            hoisted.tableResponses.set('bills:select', { data: { id: 10, invoice_number: 'INV-10' }, error: null });
            hoisted.tableResponses.set('bill_items:select', { data: [{ product_id: 7, quantity: 3 }], error: null });
            hoisted.tableResponses.set('bill_audit:insert', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:delete', { data: null, error: null });
            hoisted.tableResponses.set('bills:delete', { data: null, error: new Error('FK violation') });

            await expect(handler({}, { billId: 10, reason: 'Cancel' })).rejects.toThrow(/FK violation/);
            expect(hoisted.rpcSpy).not.toHaveBeenCalled();
        });

        it('delete-bill restores stock only AFTER bill_items and bills delete succeed', async () => {
            const handler = hoisted.ipcHandlers.get('delete-bill')!;
            hoisted.tableResponses.set('bills:select', { data: { id: 11, invoice_number: 'INV-11' }, error: null });
            hoisted.tableResponses.set('bill_items:select', { data: [{ product_id: 7, quantity: 3 }], error: null });
            hoisted.tableResponses.set('bill_audit:insert', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:delete', { data: null, error: null });
            hoisted.tableResponses.set('bills:delete', { data: null, error: null });
            hoisted.rpcSpy.mockImplementation(async (fn: string, args: any) => {
                hoisted.deleteOrder.push(`rpc:${fn}:${args.p_id}:${args.qty}`);
                return { data: null, error: null };
            });

            const res = await handler({}, { billId: 11, reason: 'Cancel' });
            expect(res.success).toBe(true);
            expect(hoisted.deleteOrder).toEqual([
                'delete:bill_items',
                'delete:bills',
                'rpc:increment_product_qty:7:3',
            ]);
        });

        it('update-bill applies net stock delta only after bill & items commit (no double-decrement)', async () => {
            const handler = hoisted.ipcHandlers.get('update-bill')!;
            hoisted.tableResponses.set('bills:select', { data: { id: 20, subtotal: 300, grand_total: 300 }, error: null });
            hoisted.tableResponses.set('bill_items:select', {
                data: [
                    { product_id: 1, quantity: 5 }, // unchanged (5 -> 5 => delta 0)
                    { product_id: 2, quantity: 2 }, // increased (2 -> 5 => delta +3 => decrement 3)
                    { product_id: 3, quantity: 4 }, // decreased (4 -> 1 => delta -3 => increment 3)
                ],
                error: null,
            });
            hoisted.tableResponses.set('bills:update', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:delete', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:insert', { data: null, error: null });
            hoisted.rpcSpy.mockResolvedValue({ data: { applied: true }, error: null });

            const res = await handler({}, {
                bill_id: 20,
                subtotal: 300,
                grand_total: 300,
                items: [
                    { product_id: 1, product_name: 'A', quantity: 5, mrp: 10, price: 10 },
                    { product_id: 2, product_name: 'B', quantity: 5, mrp: 10, price: 10 },
                    { product_id: 3, product_name: 'C', quantity: 1, mrp: 10, price: 10 },
                ],
            });

            expect(res.success).toBe(true);
            // Product 1 unchanged -> 0 RPCs; Product 2 +3 -> apply_inventory_decrement(3); Product 3 -3 -> increment_product_qty(3)
            expect(hoisted.rpcSpy).toHaveBeenCalledTimes(2);
            expect(hoisted.rpcSpy).toHaveBeenCalledWith('apply_inventory_decrement', expect.objectContaining({
                p_product_id: 2,
                p_quantity: 3,
            }));
            expect(hoisted.rpcSpy).toHaveBeenCalledWith('increment_product_qty', {
                p_id: 3,
                qty: 3,
            });
        });

        it('update-bill makes zero stock mutations if bill_items insert fails', async () => {
            const handler = hoisted.ipcHandlers.get('update-bill')!;
            hoisted.tableResponses.set('bills:select', { data: { id: 21, subtotal: 100, grand_total: 100 }, error: null });
            hoisted.tableResponses.set('bill_items:select', { data: [{ product_id: 2, quantity: 2 }], error: null });
            hoisted.tableResponses.set('bills:update', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:delete', { data: null, error: null });
            hoisted.tableResponses.set('bill_items:insert', { data: null, error: new Error('insert failed') });

            await expect(handler({}, {
                bill_id: 21,
                subtotal: 100,
                grand_total: 100,
                items: [{ product_id: 2, product_name: 'B', quantity: 4, mrp: 25, price: 25 }],
            })).rejects.toThrow(/insert failed/);
            expect(hoisted.rpcSpy).not.toHaveBeenCalled();
        });
    });

    describe('5. create-voucher strict double-entry validation & rollback', () => {
        it('rejects dual-sided single rows and rolls back header if a ledger does not exist', async () => {
            const handler = hoisted.ipcHandlers.get('create-voucher')!;

            await expect(handler({}, {
                voucherType: 'Journal',
                voucherDate: '2026-12-13',
                narration: 'Dual-sided row',
                rows: [
                    { type: 'Dr', debit: 100, credit: 50, particulars: 'Cash' },
                    { type: 'Cr', debit: 0, credit: 100, particulars: 'Sales' },
                ],
            })).rejects.toThrow(/cannot carry both debit and credit/i);

            hoisted.tableResponses.set('vouchers:select', { data: { voucher_number: '5' }, error: null });
            hoisted.tableResponses.set('vouchers:insert', { data: { id: 501 }, error: null });
            hoisted.tableResponses.set('ledgers:select', { data: null, error: null });
            hoisted.tableResponses.set('voucher_entries:delete', { data: null, error: null });
            hoisted.tableResponses.set('vouchers:delete', { data: null, error: null });

            await expect(handler({}, {
                voucherType: 'Journal',
                voucherDate: '2026-12-13',
                narration: 'Missing ledger',
                rows: [
                    { type: 'Dr', debit: 100, credit: 0, particulars: 'NonExistentLedger' },
                    { type: 'Cr', debit: 0, credit: 100, particulars: 'Sales' },
                ],
            })).rejects.toThrow(/was not found/i);

            expect(hoisted.deleteOrder).toEqual(['delete:voucher_entries', 'delete:vouchers']);
        });
    });

    describe('6. get-active-sessions migration-007 column safety', () => {
        it('uses device_sessions + safe users projection without querying revoked presence columns', async () => {
            const handler = hoisted.ipcHandlers.get('get-active-sessions')!;
            let usersSelectCols = '';
            hoisted.tableResponses.set('device_sessions:select', {
                data: [{ device_id: 'dev-1', username: 'dev_admin', platform: 'darwin', last_seen: new Date().toISOString() }],
                error: null,
            });
            hoisted.tableResponses.set('users:select', (state: any) => {
                usersSelectCols = state.selectCols || '';
                return {
                    data: [{ id: 1, username: 'dev_admin', full_name: 'Local Dev Admin', role: 'admin', is_active: 1 }],
                    error: null,
                };
            });

            const res = await handler({});
            expect(res.success).toBe(true);
            expect(res.data).toHaveLength(1);
            expect(res.data[0]).toMatchObject({ id: 1, username: 'dev_admin', device_type: 'PC' });
            expect(usersSelectCols).not.toMatch(/is_online|device_type|last_active_at|password_hash|auth_id/);
        });
    });
});
