import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakePricingService } from '../../electron/services/make/MakePricingService';

const { fromMock, rpcMock, executeWriteMock } = vi.hoisted(() => ({
    fromMock: vi.fn(),
    rpcMock: vi.fn().mockResolvedValue({ data: null, error: null }),
    executeWriteMock: vi.fn(async (fn: any) => fn({ from: fromMock })),
}));

vi.mock('electron', () => ({
    app: {
        getPath: vi.fn(() => process.cwd()),
        getAppPath: vi.fn(() => process.cwd()),
        isPackaged: false,
        getName: vi.fn(() => 'LE-SOFT'),
        getVersion: vi.fn(() => '1.9.3-test.3'),
    },
    BrowserWindow: {
        getFocusedWindow: vi.fn(() => null),
        getAllWindows: vi.fn(() => []),
    },
    dialog: {
        showOpenDialog: vi.fn(),
        showSaveDialog: vi.fn(),
    },
}));

vi.mock('../../electron/supabase', () => {
    const client = {
        from: (...args: any[]) => fromMock(...args),
        rpc: (...args: any[]) => rpcMock(...args),
    };
    return {
        default: client,
        supabase: client,
        supabaseAdmin: null,
        nasClient: client,
        isNasOnline: true,
        failoverEngine: {
            getActiveClient: vi.fn(() => client),
            executeWrite: executeWriteMock,
            executeRead: vi.fn(async (fn: any) => ({ ...(await fn(client)), databaseUsed: 'NAS' })),
        },
        reinitSupabaseClients: vi.fn(),
        getNasStorageCandidates: vi.fn(() => []),
        getCfAccessHeaders: vi.fn(() => ({})),
        getNasStorageAuthHeaders: vi.fn(() => ({})),
        getDbClients: vi.fn(() => ({ nas: client, supabase: null, active: client })),
    };
});

import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { QuotationService } from '../../electron/services/quotation/QuotationService';
import { SessionManager } from '../../electron/session-manager';

function createQueryChain(resolvedValue: any) {
    const chain: any = {
        select: vi.fn(() => chain),
        insert: vi.fn(() => chain),
        update: vi.fn(() => chain),
        delete: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        in: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        single: vi.fn().mockResolvedValue(resolvedValue),
        maybeSingle: vi.fn().mockResolvedValue(resolvedValue),
        then: (resolve: any, reject: any) => Promise.resolve(resolvedValue).then(resolve, reject),
    };
    return chain;
}

describe('LE-SOFT v1.9.3-test.3 — MAKE Pricing & Quotation Audit Remediations', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        rpcMock.mockResolvedValue({ data: null, error: null });
    });

    it('deducts line-item discounts from finalSalePrice and blocks combined line+order discounts over max cap', () => {
        const lineOnly = MakePricingService.calculateAndValidateTotals(
            [
                {
                    product_id: 1,
                    product_name: 'Wardrobe',
                    quantity: 2,
                    item_cost_price: 10000,
                    item_sale_price: 20000,
                    max_discount_type: 'percent',
                    max_discount_value: 15,
                    discount_type: 'percent',
                    discount_value: 10,
                },
            ],
            null
        );
        expect(lineOnly.isValid).toBe(true);
        expect(lineOnly.subtotal).toBe(40000);
        expect(lineOnly.discountAmount).toBe(4000);
        expect(lineOnly.finalPrice).toBe(36000);

        // Combined line (10% = 4,000) + order (10% = 4,000) = 8,000 > 15% cap (6,000) -> must fail closed!
        const combinedExceeds = MakePricingService.calculateAndValidateTotals(
            [
                {
                    product_id: 1,
                    product_name: 'Wardrobe',
                    quantity: 2,
                    item_cost_price: 10000,
                    item_sale_price: 20000,
                    max_discount_type: 'percent',
                    max_discount_value: 15,
                    discount_type: 'percent',
                    discount_value: 10,
                },
            ],
            { discount_type: 'percent', discount_value: 10 }
        );
        expect(combinedExceeds.isValid).toBe(false);
        expect(combinedExceeds.error).toMatch(/Combined discount/i);
    });

    it('fails closed when make_products prefetch errors, rejects missing product IDs, and locks catalog max_discount limits to DB values', async () => {
        const salesSession = {
            userId: 5,
            id: 5,
            username: 'sales1',
            fullName: 'Sales One',
            role: 'salesperson',
            permissions: { write_make: true },
            loginTime: new Date().toISOString(),
        };

        // 1. Prefetch DB error must abort order creation (cannot fall through using payload limits)
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_products') {
                return createQueryChain({ data: null, error: { message: 'connection refused' } });
            }
            return createQueryChain({ data: null, error: null });
        });

        const errRes = await MakeOrderService.createOrder({
            idempotency_key: '91111111-1111-4111-8111-111111111111',
            customer_name: 'Test Customer',
            reference_bill_no: 'REF-1',
            target_delivery_days: 7,
            items: [
                {
                    product_id: 101,
                    product_name: 'Chair',
                    quantity: 1,
                    item_sale_price: 5000,
                    max_discount_type: 'percent',
                    max_discount_value: 99,
                },
            ],
        } as any, salesSession);
        expect(errRes.success).toBe(false);
        expect(errRes.error).toMatch(/Unable to verify catalog pricing rules/i);

        // 2. Missing product ID must reject cleanly
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_products') {
                return createQueryChain({ data: [], error: null });
            }
            return createQueryChain({ data: null, error: null });
        });
        const missingRes = await MakeOrderService.createOrder({
            idempotency_key: '92222222-2222-4222-8222-222222222222',
            customer_name: 'Test Customer',
            reference_bill_no: 'REF-2',
            target_delivery_days: 7,
            items: [{ product_id: 99999, product_name: 'Phantom Item', quantity: 1, item_sale_price: 5000 }],
        } as any, salesSession);
        expect(missingRes.success).toBe(false);
        expect(missingRes.error).toMatch(/Referenced catalog product #99999 was not found/i);

        // 3. Payload attempts max_discount_value: 99 when DB limit is 10 -> DB limit wins and blocks 25% discount
        fromMock.mockImplementation((table: string) => {
            if (table === 'make_products') {
                return createQueryChain({
                    data: [{
                        id: 101,
                        product_code: '2200',
                        product_name: 'Chair',
                        is_active: true,
                        cost_price: 3000,
                        sale_price: 5000,
                        max_discount_type: 'percent',
                        max_discount_value: 10,
                    }],
                    error: null,
                });
            }
            return createQueryChain({ data: [], error: null });
        });
        const tamperRes = await MakeOrderService.createOrder({
            idempotency_key: '93333333-3333-4333-8333-333333333333',
            customer_name: 'Test Customer',
            reference_bill_no: 'REF-3',
            target_delivery_days: 7,
            discount_type: 'percent',
            discount_value: 25,
            items: [{
                product_id: 101,
                product_name: 'Chair',
                quantity: 1,
                item_sale_price: 5000,
                max_discount_type: 'percent',
                max_discount_value: 99,
            }],
        } as any, salesSession);
        expect(tamperRes.success).toBe(false);
        expect(tamperRes.error).toMatch(/exceeds the maximum permitted discount limit of 10%/i);
    });

    it('rejects empty quotations even with forged grandTotal and sends updates through the atomic RPC', async () => {
        const adminSession = {
            userId: 1,
            id: 1,
            username: 'admin1',
            fullName: 'Admin One',
            role: 'admin',
            permissions: {},
            loginTime: new Date().toISOString(),
        };

        await expect(QuotationService.createQuotation({
            quoteDate: '2026-12-16',
            grandTotal: 99999,
            items: [],
        }, adminSession)).rejects.toThrow(/at least one item/i);

        fromMock.mockImplementation((table: string) => {
            if (table === 'quotations') {
                return {
                    select: vi.fn(() => createQueryChain({
                        data: { id: 77, quote_number: 'LE-QT-2026-077', valid_days: 5, quote_date: '2026-12-16', created_by_user_id: 1, updated_at: '2026-12-16T00:00:00.000Z' },
                        error: null,
                    })),
                };
            }
            return createQueryChain({ data: null, error: null });
        });

        SessionManager.setOperatorSessionToken('verified-test-operator-session-token-123456789');
        rpcMock.mockResolvedValueOnce({ data: null, error: { code: '23514', message: 'forced transaction rollback' } });
        await expect(QuotationService.updateQuotation({
            id: 77,
            quoteDate: '2026-12-16',
            items: [{ itemName: 'Replacement Chair', quantity: 2, unit: 'pcs', rate: 8000 }],
        }, adminSession)).rejects.toThrow(/forced transaction rollback/i);
        expect(rpcMock).toHaveBeenCalledWith('erp_update_quotation_atomic', expect.objectContaining({
            p_session_token: 'verified-test-operator-session-token-123456789',
            p_id: 77,
            p_expected_updated_at: '2026-12-16T00:00:00.000Z',
            p_items: expect.arrayContaining([expect.objectContaining({ item_name: 'Replacement Chair', rate: 8000 })]),
        }));
        expect(fromMock).not.toHaveBeenCalledWith('quotation_items');
        SessionManager.clearSession();

        // Unauthorized local filesystem path outside app/userData storage must be stripped from PDF HTML
        const html = QuotationService.renderOfficialPdfHtml({
            quote_number: 'LE-QT-TEST',
            items: [{ sl_no: 1, item_name: 'Desk', specification: 'Spec', unit: 'pcs', quantity: 1, rate: 5000, image_path: '/etc/passwd' }],
        });
        expect(html).not.toContain('/etc/passwd');
        expect(html).not.toContain('root:');
    });
});
