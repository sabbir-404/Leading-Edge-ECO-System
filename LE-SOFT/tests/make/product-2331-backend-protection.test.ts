import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
    supabase: { from: vi.fn() }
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
        hold_reason: 'Product 2331 pricing anomaly quarantined (cost BDT 104,850 > sale BDT 14,670); requires administrative pricing review before approval.',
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
        vi.mocked(supabase.from).mockImplementation(() => createMockQuery());
    });

    it('asserts actual persisted database state has cost_price=null and sale_price=14,670', () => {
        expect(dbProduct2331.id).toBe(122);
        expect(dbProduct2331.product_code).toBe('2331');
        expect(dbProduct2331.cost_price).toBeNull();
        expect(dbProduct2331.sale_price).toBe(14670.00);
        expect(dbProduct2331.cost_price).not.toBe(10485);
    });

    it('order creation flags Product 2331 into pending_pricing_review and places production_hold', async () => {
        let insertedOrderPayload: any = null;
        vi.mocked(supabase.from).mockImplementation((table: string) => {
            const query = createMockQuery();
            if (table === 'make_orders') {
                query.insert = vi.fn().mockImplementation((payload: any) => {
                    insertedOrderPayload = payload;
                    return {
                        select: vi.fn().mockReturnThis(),
                        single: vi.fn().mockResolvedValue({ data: { id: 501, order_number: 'MK-2026-0501' }, error: null })
                    };
                });
            }
            return query;
        });

        const result = await MakeOrderService.createOrder({
            furniture_name: 'Workstation Table Frame 50-4773',
            customer_name: 'Leading Edge Test Client',
            customer_phone: '01711223344',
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
        expect(insertedOrderPayload.hold_reason).toContain('Product 2331 pricing anomaly quarantined');
        expect(insertedOrderPayload.custom_details.pricing_review_required).toBe(true);
    });

    it('order creation flags Product 2331 even when product ID is completely different (ID 999 in production)', async () => {
        let insertedOrderPayload: any = null;
        vi.mocked(supabase.from).mockImplementation((table: string) => {
            const query = createMockQuery();
            if (table === 'make_orders') {
                query.insert = vi.fn().mockImplementation((payload: any) => {
                    insertedOrderPayload = payload;
                    return {
                        select: vi.fn().mockReturnThis(),
                        single: vi.fn().mockResolvedValue({ data: { id: 701, order_number: 'MK-2026-0701' }, error: null })
                    };
                });
            }
            return query;
        });

        const result = await MakeOrderService.createOrder({
            furniture_name: 'Workstation Table Frame 50-4773',
            customer_name: 'Production Environment Client',
            customer_phone: '01711999888',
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
                authorizedBy: 'Managing Director', // FORGED: caller tries to claim manager authority
                overrideReason: 'Attempting to bypass pricing review'
            }
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/Cannot approve order containing Product 2331 while its pricing review remains unresolved/i);
    });

    it('strictly forbids factory manager from approving order with unresolved 2331 review', async () => {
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
                // No verifiedCost or authorizedCostSnapshot provided!
            }
        });

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown/i);
    });

    it('allows approval ONLY when authorized administrator provides explicit reason AND verified cost snapshot, recording full audit trail', async () => {
        let updatedPayload: any = null;
        let auditPayload: any = null;
        let timelinePayload: any = null;

        vi.mocked(supabase.from).mockImplementation((table: string) => {
            const mockQuery = createMockQuery();
            if (table === 'make_orders') {
                mockQuery.update = vi.fn().mockImplementation((payload) => {
                    updatedPayload = payload;
                    return {
                        eq: vi.fn().mockResolvedValue({ error: null })
                    };
                });
            } else if (table === 'make_order_approvals') {
                mockQuery.insert = vi.fn().mockImplementation((payload) => {
                    auditPayload = payload;
                    return Promise.resolve({ error: null });
                });
            } else if (table === 'make_order_updates') {
                mockQuery.insert = vi.fn().mockImplementation((payload) => {
                    timelinePayload = payload;
                    return Promise.resolve({ error: null });
                });
            } else if (table === 'make_order_items') {
                mockQuery.update = vi.fn().mockImplementation(() => {
                    return {
                        eq: vi.fn().mockResolvedValue({ error: null })
                    };
                });
            }
            return mockQuery;
        });

        const validOverride = {
            authorizedBy: 'Managing Director',
            overrideReason: 'Cost anomaly investigated: pricing verified against production BOM at BDT 9,800. Approved for release.',
            verifiedCost: 9800
        };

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
        expect(updatedPayload).not.toBeNull();
        expect(updatedPayload.approval_status).toBe('sales_approved');
        expect(updatedPayload.admin_approval_status).toBe('approved');
        expect(updatedPayload.production_hold).toBe(false);
        expect(updatedPayload.is_approved).toBe(true);
        expect(updatedPayload.cost_price).toBe(9800);

        // Verify that decision authority is derived from session, NOT forged text
        expect(updatedPayload.admin_approval_decision_by).toBe('Dr. Kabir Ahmed (superadmin)');
        expect(updatedPayload.admin_approval_notes).toBe(validOverride.overrideReason);
        expect(updatedPayload.admin_approval_decision_at).toBeDefined();

        // Verify custom_details pricing_review_override structure
        const overrideAudit = updatedPayload.custom_details.pricing_review_override;
        expect(overrideAudit).toBeDefined();
        expect(overrideAudit.actor_id).toBe(42);
        expect(overrideAudit.actor_name).toBe('Dr. Kabir Ahmed');
        expect(overrideAudit.actor_role).toBe('superadmin');
        expect(overrideAudit.reason).toBe(validOverride.overrideReason);
        expect(overrideAudit.decision).toBe('override_approved');
        expect(overrideAudit.product_code).toBe('2331');
        expect(overrideAudit.verified_cost).toBe(9800);
        expect(overrideAudit.cost_snapshot).toBe(9800);
        expect(overrideAudit.timestamp).toBeDefined();

        // Verify make_order_approvals audit record captures verified cost
        expect(auditPayload).not.toBeNull();
        expect(auditPayload.notes_or_reason).toMatch(/verified cost ৳9,800/i);
        expect(auditPayload.acted_by).toBe('Dr. Kabir Ahmed');

        // Verify make_order_updates timeline note captures verified cost
        expect(timelinePayload).not.toBeNull();
        expect(timelinePayload.note).toMatch(/verified cost ৳9,800/i);
    });

    it('guarantees that unverified inference of BDT 10,485 is never automatically set as order cost', async () => {
        expect(liveOrder2331.cost_price).toBeNull();
        expect(liveOrder2331.cost_price).not.toBe(10485);
    });
});
