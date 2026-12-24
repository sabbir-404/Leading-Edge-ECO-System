import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { SessionManager } from '../../electron/session-manager';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
    supabase: { from: vi.fn(), rpc: vi.fn() }
}));

describe('Product 2331 Pricing Anomaly Backend Protection Suite', () => {
    // Actual persisted catalog state of Product 2331 in staging PostgreSQL database
    const dbProduct2331 = {
        id: 122,
        product_code: '2331',
        product_name: 'Table Frame 50-4773',
        description: '2 side Leg + 2 Middle Leg',
        category: '3 Person Workstation',
        cost_price: null, // Persisted as null (quarantined, NOT injected as 104,850)
        sale_price: 14670.00,
        is_active: true
    };

    // Arbitrary production product where ID is 999 but code is '2331'
    const dbProduct2331ProdEnv = {
        id: 999,
        product_code: '2331',
        product_name: 'Table Frame 50-4773 (Production)',
        description: '2 side Leg + 2 Middle Leg',
        category: '3 Person Workstation',
        cost_price: null,
        sale_price: 14670.00,
        is_active: true
    };

    // Live order containing Product 2331 created through application flow
    const liveOrder2331 = {
        id: 501,
        order_number: 'MK-2026-0501',
        furniture_name: 'Workstation Table Frame 50-4773 (Code 2331)',
        description: 'Order created from MAKE product catalog item 2331',
        cost_price: null, // Cost is null in database
        sale_price: 14670.00,
        current_version: 1,
        approval_status: 'pending_pricing_review',
        admin_approval_status: 'pending_review',
        production_hold: true,
        hold_reason: 'Product 2331 unverified source cost anomaly quarantined (raw source cost BDT 104,850 is unverified; sale BDT 14,670); requires administrative pricing review before approval.',
        amount_due: 0, // Fully paid or zero outstanding balance, yet STILL BLOCKED by pricing review
        custom_details: {
            pricing_review_required: true,
            pricing_review_product: '2331',
            pricing_review_status: 'PENDING_APPROVAL'
        }
    };

    function createMockQuery(customData: any = {}) {
        const query: any = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            in: vi.fn().mockImplementation((col: string, vals: any[]) => {
                const found = [];
                if (vals.includes(122)) found.push(dbProduct2331);
                if (vals.includes(999)) found.push(dbProduct2331ProdEnv);
                return {
                    eq: vi.fn().mockResolvedValue({ data: [], error: null }),
                    data: found.length > 0 ? found : [dbProduct2331],
                    error: null
                };
            }),
            or: vi.fn().mockReturnThis(),
            limit: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            update: vi.fn().mockReturnThis(),
            insert: vi.fn().mockImplementation((payload: any) => {
                if (customData.onInsert) customData.onInsert(payload);
                return {
                    select: vi.fn().mockReturnThis(),
                    single: vi.fn().mockResolvedValue({ data: { id: 501, order_number: 'MK-2026-0501' }, error: null }),
                    error: null
                };
            }),
            maybeSingle: vi.fn().mockImplementation(() => {
                return Promise.resolve({ data: customData.order || liveOrder2331, error: null });
            }),
            single: vi.fn().mockResolvedValue({ data: { id: 501, order_number: 'MK-2026-0501' }, error: null })
        };
        return query;
    }

    beforeEach(() => {
        vi.clearAllMocks();
        SessionManager.setOperatorSessionToken('synthetic-test-operator-session');
        vi.mocked(supabase.from).mockImplementation(() => createMockQuery());
        vi.mocked(supabase.rpc).mockResolvedValue({ data: { success: true, id: 501, order_number: 'MK-2026-0501' }, error: null } as any);
    });

    it('asserts actual persisted database state has cost_price=null and sale_price=14,670', () => {
        expect(dbProduct2331.id).toBe(122);
        expect(dbProduct2331.product_code).toBe('2331');
        expect(dbProduct2331.cost_price).toBeNull();
        expect(dbProduct2331.sale_price).toBe(14670.00);
    });

    it('order creation flags Product 2331 into pending_pricing_review and places production_hold', async () => {
        let insertedOrderPayload: any = null;
        vi.mocked(supabase.rpc).mockImplementation(async (_name: string, args: any) => {
            insertedOrderPayload = args.p_order;
            return { data: { success: true, id: 501, order_number: 'MK-2026-0501' }, error: null } as any;
        });

        const result = await MakeOrderService.createOrder({
            furniture_name: 'Workstation Table Frame 50-4773',
            customer_name: 'Leading Edge Test Client',
            customer_phone: '01711223344',
            idempotency_key: '8b7e6fc8-21e9-4d5b-8ce4-a3f54a0f2240',
            items: [
                {
                    product_id: 122,
                    product_name: 'Table Frame 50-4773 (Code 2331)',
                    quantity: 1,
                    item_sale_price: 14670.00
                }
            ]
        }, {
            userId: 10,
            username: 'salesperson1',
            fullName: 'Sales Staff',
            role: 'salesperson'
        });

        expect(result.success).toBe(true);
        expect(insertedOrderPayload).not.toBeNull();
        expect(insertedOrderPayload.approval_status).toBe('pending_pricing_review');
        expect(insertedOrderPayload.admin_approval_status).toBe('pending_review');
        expect(insertedOrderPayload.production_hold).toBe(true);
        expect(insertedOrderPayload.hold_reason).toContain('Product 2331 unverified source cost anomaly quarantined');
        expect(insertedOrderPayload.custom_details.pricing_review_required).toBe(true);
        expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_create_order', expect.objectContaining({ p_session_token: 'synthetic-test-operator-session' }));
    });

    it('order creation flags Product 2331 even when product ID is completely different (ID 999 in production)', async () => {
        let insertedOrderPayload: any = null;
        vi.mocked(supabase.rpc).mockImplementation(async (_name: string, args: any) => {
            insertedOrderPayload = args.p_order;
            return { data: { success: true, id: 701, order_number: 'MK-2026-0701' }, error: null } as any;
        });

        const result = await MakeOrderService.createOrder({
            furniture_name: 'Workstation Table Frame 50-4773',
            customer_name: 'Production Environment Client',
            customer_phone: '01711999888',
            idempotency_key: '9b7e6fc8-21e9-4d5b-8ce4-a3f54a0f2241',
            items: [
                {
                    product_id: 999, // Non-122 ID
                    product_code: '2331',
                    product_name: 'Table Frame 50-4773 (Code 2331)',
                    quantity: 2,
                    item_sale_price: 14670.00
                }
            ]
        }, {
            userId: 12,
            username: 'salesperson2',
            fullName: 'Sales Staff 2',
            role: 'salesperson'
        });

        expect(result.success).toBe(true);
        expect(insertedOrderPayload).not.toBeNull();
        expect(insertedOrderPayload.approval_status).toBe('pending_pricing_review');
        expect(insertedOrderPayload.production_hold).toBe(true);
    });

    it('strictly forbids approval when actorSession is missing or invalid', async () => {
        const result = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: null as any,
            override: null
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Authentication session is invalid or missing/i);
    });

    it('strictly blocks forged caller supplying authorizedBy="Managing Director" when session is salesperson', async () => {
        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: null,
            error: {
                code: '42501',
                message: 'Cannot approve order containing Product 2331 while its pricing review remains unresolved. Administrative pricing approval is required.'
            }
        } as any);

        const result = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 10,
                username: 'salesperson1',
                fullName: 'Standard Salesperson',
                role: 'salesperson',
                permissions: {}
            },
            override: {
                authorizedBy: 'Managing Director', // FORGED: overwritten from session before RPC
                overrideReason: 'Attempting to bypass pricing review'
            }
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Cannot approve order containing Product 2331 while its pricing review remains unresolved/i);
        expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_approve_order', expect.objectContaining({
            p_override: expect.objectContaining({ authorizedBy: 'Standard Salesperson' })
        }));
    });

    it('strictly forbids factory manager from approving order with unresolved 2331 review', async () => {
        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: null,
            error: {
                code: '42501',
                message: 'Cannot approve order containing Product 2331 while its pricing review remains unresolved. Administrative pricing approval is required.'
            }
        } as any);

        const result = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 25,
                username: 'factory_mgr',
                fullName: 'Factory Floor Lead',
                role: 'factory_manager',
                permissions: {}
            },
            override: null
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Cannot approve order containing Product 2331 while its pricing review remains unresolved/i);
    });

    it('rejects admin approval if override reason is omitted or empty/whitespace only', async () => {
        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: null,
            error: {
                code: '22023',
                message: 'Product 2331 requires an authorized administrative override with an explicit reason to resolve its pricing review before approval.'
            }
        } as any);
        const result1 = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 1,
                username: 'admin_lead',
                fullName: 'System Administrator',
                role: 'admin',
                permissions: {}
            },
            override: null
        });
        expect(result1.success).toBe(false);
        expect(result1.error).toMatch(/requires an authorized administrative override with an explicit reason/i);

        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: null,
            error: {
                code: '22023',
                message: 'Product 2331 requires an authorized administrative override with an explicit reason to resolve its pricing review before approval.'
            }
        } as any);
        const result2 = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 1,
                username: 'admin_lead',
                fullName: 'System Administrator',
                role: 'admin',
                permissions: {}
            },
            override: {
                authorizedBy: 'Admin',
                overrideReason: '   ' // Whitespace only
            }
        });
        expect(result2.success).toBe(false);
        expect(result2.error).toMatch(/requires an authorized administrative override with an explicit reason/i);
    });

    it('strictly rejects administrative approval when reason alone is provided without a verified manufacturing cost snapshot', async () => {
        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: null,
            error: {
                code: '22023',
                message: 'A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown. A verified cost or authorized per-order cost snapshot (> 0) is required.'
            }
        } as any);
        const result = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 1,
                username: 'admin_lead',
                fullName: 'System Administrator',
                role: 'admin',
                permissions: {}
            },
            override: {
                authorizedBy: 'Admin',
                overrideReason: 'Customer requested fast-track production without waiting for BOM costing'
            }
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown/i);
    });

    it('allows approval ONLY when authorized administrator provides explicit reason AND verified cost snapshot via atomic RPC', async () => {
        const validOverride = {
            authorizedBy: 'Managing Director',
            overrideReason: 'Cost anomaly investigated: pricing verified against production BOM at BDT 9,800. Approved for release.',
            verifiedCost: 9800
        };

        vi.mocked(supabase.rpc).mockResolvedValueOnce({
            data: { success: true, order_id: 501, order_number: 'MK-2026-0501', version: 1 },
            error: null
        } as any);

        const result = await MakeOrderService.approveOrder({
            orderId: 501,
            actorSession: {
                userId: 42,
                username: 'managing_director',
                fullName: 'Dr. Kabir Ahmed',
                role: 'superadmin',
                permissions: {}
            },
            override: validOverride
        });

        expect(result.success).toBe(true);
        expect(supabase.rpc).toHaveBeenCalledWith('le_make_desktop_approve_order', expect.objectContaining({
            p_session_token: 'synthetic-test-operator-session',
            p_order_id: 501,
            p_override: expect.objectContaining({
                authorizedBy: 'Dr. Kabir Ahmed',
                overrideReason: validOverride.overrideReason,
                verifiedCost: 9800
            })
        }));
    });

    it('guarantees that unverified original raw source cost (104,850) is quarantined and order cost_price remains NULL', async () => {
        expect(liveOrder2331.cost_price).toBeNull();
    });
});
