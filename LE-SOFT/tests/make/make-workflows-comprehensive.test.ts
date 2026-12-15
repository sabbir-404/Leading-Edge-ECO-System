import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ipcMain } from 'electron';
import { SessionManager } from '../../electron/session-manager';
import { MakePricingService } from '../../electron/services/make/MakePricingService';
import { MakeProductionService } from '../../electron/services/make/MakeProductionService';
import { MakeSearchService } from '../../electron/services/make/MakeSearchService';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';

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
        isNasOnline: true,
        getNasStorageCandidates: vi.fn(() => ['http://127.0.0.1:8081']),
        getCfAccessHeaders: vi.fn(() => ({})),
        getNasStorageAuthHeaders: vi.fn(() => ({})),
        failoverEngine: {
            executeRead: vi.fn(async (fn: any) => await fn(client)),
            executeWrite: vi.fn(async (fn: any) => await fn(client)),
        },
    };
});

vi.mock('../../electron/field-encryption', () => ({
    encryptObject: vi.fn((x) => x),
    encryptField: vi.fn((x) => x),
    decryptRows: vi.fn((x) => x),
    decryptObject: vi.fn((x) => x),
    decryptField: vi.fn((x) => x),
}));

vi.mock('../../electron/services/make/orderRelations', () => ({
    enrichMakeOrders: vi.fn(async (_c: any, rows: any[]) => rows),
}));

describe('MAKE 16-Workflow Security, Integrity & Edge-Case Verification', () => {
    beforeAll(async () => {
        (ipcMain as any).handle = vi.fn((channel: string, listener: Function) => {
            ipcHandlers.set(channel, listener);
        });
        const { registerMakeHandlers } = await import('../../electron/ipc/handlers/make');
        registerMakeHandlers();
    }, 30000);

    beforeEach(() => {
        SessionManager.clearSession();
        vi.clearAllMocks();
    });

    it('escapes PostgREST .or filter injection characters in MakeSearchService queries', () => {
        expect(MakeSearchService.escapeFilterTerm('desk,id.eq.1,(evil)')).toBe('desk id.eq.1 evil');
        expect(MakeSearchService.escapeFilterTerm("100%*\\'abc")).toBe('100 abc');
    });

    it('protects orders with money_received > 0 or bill_id from destructive delete (soft-cancels cleanly)', async () => {
        const orderUpdateSpy = vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
        const updateInsertSpy = vi.fn().mockResolvedValue({ error: null });

        fromMock.mockImplementation((table: string) => {
            if (table === 'make_orders') {
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnValue({
                        maybeSingle: vi.fn().mockResolvedValue({
                            data: {
                                id: 77,
                                order_number: 'MAKE-2026-0077',
                                status: 'Placed',
                                reference_bill_no: null,
                                bill_id: null,
                                money_received: 5000,
                            },
                            error: null,
                        }),
                    }),
                    update: orderUpdateSpy,
                };
            }
            if (table === 'make_order_updates') {
                return { insert: updateInsertSpy };
            }
            return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() };
        });

        const res = await MakeOrderService.deleteOrder(77, {
            userId: 9,
            username: 'sabbirsuperadmin',
            fullName: 'Superadmin',
            role: 'superadmin',
        });

        expect(res.success).toBe(true);
        expect(res.financiallyProtected).toBe(true);
        expect(res.error).toContain('recorded payment');
        expect(orderUpdateSpy).toHaveBeenCalledWith(expect.objectContaining({ status: 'Cancelled' }));
    });

    it('enforces order ownership on make-upsert-part and make-delete-part and denies read-only auditors', async () => {
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_orders') {
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnValue({
                        maybeSingle: vi.fn().mockResolvedValue({
                            data: { id: 501, salesman_id: 99, status: 'Placed' },
                            error: null,
                        }),
                    }),
                };
            }
            if (table === 'make_order_parts') {
                return {
                    select: vi.fn().mockReturnThis(),
                    eq: vi.fn().mockReturnValue({
                        maybeSingle: vi.fn().mockResolvedValue({
                            data: { id: 12, order_id: 501 },
                            error: null,
                        }),
                    }),
                    insert: vi.fn().mockReturnThis(),
                    update: vi.fn().mockReturnThis(),
                    delete: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) }),
                };
            }
            return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() };
        });

        // Salesperson #12 cannot upsert/delete parts on Order #501 owned by Salesperson #99
        SessionManager.setSession({ id: 12, username: 'sales12', role: 'salesman', permissions: { write_make: true, alter_make: true } });
        await expect(
            ipcHandlers.get('make-upsert-part')!({}, { order_id: 501, part_name: 'Top Panel', length: '1200' })
        ).rejects.toThrow(/Salespersons can only access their own orders/i);
        await expect(
            ipcHandlers.get('make-delete-part')!({}, 12)
        ).rejects.toThrow(/Salespersons can only access their own orders/i);

        // Read-only auditor cannot modify parts even with other flags
        SessionManager.setSession({ id: 33, username: 'auditor', role: 'make_auditor', permissions: { read_make: true } });
        const auditRes = await ipcHandlers.get('make-upsert-part')!({}, { order_id: 501, part_name: 'Panel' });
        expect(auditRes.error).toContain('Forbidden');
    });

    it('enforces MAKE permissions and cancelled metrics on make-get-dashboard-stats', async () => {
        // Non-MAKE user must be rejected
        SessionManager.setSession({ id: 44, username: 'viewer_only', role: 'viewer', permissions: { read_hrm: true } });
        await expect(ipcHandlers.get('make-get-dashboard-stats')!({})).rejects.toThrow(/Forbidden/i);

        // Superadmin gets normalized counts including cancelled
        SessionManager.setSession({ id: 9, username: 'sabbirsuperadmin', role: 'superadmin', permissions: { all: true } });
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_orders') {
                return {
                    select: vi.fn().mockReturnThis(),
                    order: vi.fn().mockResolvedValue({
                        data: [
                            { id: 1, status: 'Placed', priority: 'Normal', furniture_name: 'A' },
                            { id: 2, status: 'Work in process', priority: 'Urgent', furniture_name: 'B' },
                            { id: 3, status: 'Ready to Ship', priority: 'Normal', furniture_name: 'C' },
                            { id: 4, status: 'Delivered', priority: 'Normal', furniture_name: 'D' },
                            { id: 5, status: 'Cancelled', priority: 'Normal', furniture_name: 'E' },
                        ],
                        error: null,
                    }),
                };
            }
            return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() };
        });

        const stats = await ipcHandlers.get('make-get-dashboard-stats')!({});
        expect(stats.total).toBe(5);
        expect(stats.pending).toBe(1);
        expect(stats.inProgress).toBe(1);
        expect(stats.readyForDispatch).toBe(1);
        expect(stats.delivered).toBe(1);
        expect(stats.cancelled).toBe(1);
    });

    it('sanitizes factory_manager and salesperson responses consistently in make-search-orders', async () => {
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_orders') {
                return {
                    select: vi.fn().mockReturnThis(),
                    order: vi.fn().mockReturnValue({
                        limit: vi.fn().mockResolvedValue({
                            data: [
                                {
                                    id: 1,
                                    order_number: 'MAKE-1',
                                    salesman_id: 12,
                                    approval_status: 'sales_approved',
                                    amount_due: 0,
                                    admin_approval_status: 'none',
                                    sale_price: 55000,
                                    customer_name: 'Private Client',
                                    customer_phone: '01700000001',
                                    current_stage_photo: 'photos/stage1.jpg',
                                },
                                {
                                    id: 2,
                                    order_number: 'MAKE-2',
                                    salesman_id: 12,
                                    approval_status: 'pending',
                                    amount_due: 10000,
                                    admin_approval_status: 'none',
                                    sale_price: 25000,
                                },
                            ],
                            error: null,
                        }),
                    }),
                };
            }
            return { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() };
        });

        // Factory sees only sales-approved / released orders and zero financial/PII customer details
        SessionManager.setSession({ id: 21, username: 'factory1', role: 'factory_manager', permissions: { read_make: true } });
        const factoryOrders = await ipcHandlers.get('make-search-orders')!({});
        expect(factoryOrders).toHaveLength(1);
        expect(factoryOrders[0].id).toBe(1);
        expect(factoryOrders[0].sale_price).toBeUndefined();
        expect(factoryOrders[0].customer_name).toBeUndefined();
        expect(factoryOrders[0].customer_phone).toBeUndefined();

        // Sales without view_product_sale_price cannot see sale_price or factory stage photos
        SessionManager.setSession({ id: 12, username: 'sales12', role: 'salesman', permissions: { read_make: true } });
        const salesOrders = await ipcHandlers.get('make-search-orders')!({});
        expect(salesOrders).toHaveLength(2);
        expect(salesOrders[0].sale_price).toBeUndefined();
        expect(salesOrders[0].current_stage_photo).toBeUndefined();
    });

    it('enforces multi-item pricing calculations, loss-making guards, and canonical 8-stage progression', () => {
        const calc = MakePricingService.calculateAndValidateTotals(
            [
                { product_name: 'Desk', quantity: 2, item_cost_price: 10000, item_sale_price: 15000, max_discount_type: 'percent', max_discount_value: 20 },
            ],
            { discount_type: 'percent', discount_value: 10 }
        );
        expect(calc.isValid).toBe(true);
        expect(calc.totalCostPrice).toBe(20000);
        expect(calc.finalPrice).toBe(27000);
        expect(calc.isLossMaking).toBe(false);

        const skipCheck = MakeProductionService.validateTransition('Work in process', 'Primary QC');
        expect(skipCheck.allowed).toBe(false);
        expect(skipCheck.error).toContain('Production On Going');

        const regressCheck = MakeProductionService.validateTransition('Packaging', 'Primary QC');
        expect(regressCheck.allowed).toBe(false);
    });
});
