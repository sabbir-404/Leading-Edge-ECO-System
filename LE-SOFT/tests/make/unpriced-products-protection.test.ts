import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { MakePricingService } from '../../electron/services/make/MakePricingService';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
    supabase: { from: vi.fn() }
}));

describe('Unpriced 50-4772 Products (Codes 2200-2217) Protection Suite', () => {
    // Simulated unpriced order created from unpriced catalog series 50-4772
    const unpricedOrder = {
        id: 2205,
        order_number: 'MK-2026-2205',
        furniture_name: 'Table Frame 50-4772 (Code 2205)',
        cost_price: null,
        sale_price: null,
        current_version: 1,
        approved_version: null,
        approval_status: 'awaiting_designer',
        status: 'Awaiting Pricing',
        items: [
            {
                id: 1,
                product_code: '2205',
                product_name: 'Table Frame 50-4772',
                quantity: 2,
                item_cost_price: null,
                item_sale_price: null
            }
        ]
    };

    beforeEach(() => {
        vi.clearAllMocks();
        const query: any = {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            in: vi.fn().mockResolvedValue({ data: [{ id: 1 }], error: null }),
            update: vi.fn().mockReturnThis(),
            insert: vi.fn().mockResolvedValue({ error: null }),
            maybeSingle: vi.fn().mockResolvedValue({ data: unpricedOrder, error: null })
        };
        vi.mocked(supabase.from).mockReturnValue(query);
    });

    describe('Backend / Service-Level Order Approval Gates', () => {
        it('strictly rejects order approval when sale_price is null (unpriced 50-4772 product)', () => {
            const check = MakePricingService.validateApprovalPricing(
                Number(unpricedOrder.cost_price || 0),
                unpricedOrder.sale_price !== null ? Number(unpricedOrder.sale_price) : null,
                null
            );

            expect(check.allowed).toBe(false);
            expect(check.error).toContain('Order cannot be approved without a defined sale price');
        });

        it('strictly forbids salespeople and factory managers from setting pricing on unpriced items', async () => {
            const unauthorizedRoles = ['salesperson', 'salesman', 'factory_manager', 'factory'];

            for (const role of unauthorizedRoles) {
                const result = await MakeOrderService.saveDesignerSpecsAndPricing({
                    orderId: 2205,
                    costPrice: 5000,
                    salePrice: 7500,
                    actorSession: {
                        userId: 101,
                        username: 'sales_user',
                        fullName: 'Sales Staff',
                        role,
                        permissions: {}
                    }
                });

                expect(result.success).toBe(false);
                expect(result.error).toMatch(/cannot edit order (cost|sale) prices/i);
            }
        });

        it('allows authorized Furniture Designer to set specifications and approved pricing', async () => {
            const designerSession = {
                userId: 42,
                username: 'designer_pro',
                fullName: 'Lead Furniture Designer',
                role: 'furniture_designer',
                permissions: {
                    set_make_cost_price: true,
                    set_make_sale_price: true
                }
            };

            const result = await MakeOrderService.saveDesignerSpecsAndPricing({
                orderId: 2205,
                costPrice: 6500,
                salePrice: 9200,
                items: [
                    {
                        id: 1,
                        quantity: 2,
                        item_cost_price: 3250,
                        item_sale_price: 4600
                    }
                ],
                actorSession: designerSession,
                modificationReason: 'Designer approved custom frame dimensions and determined costing'
            });

            expect(result.success).toBe(true);
            expect(result.totalCostPrice).toBe(6500);
            expect(result.totalSalePrice).toBe(9200);
        });

        it('allows order approval ONLY after designer pricing has been applied and validated', () => {
            // After designer assigns 6500 cost and 9200 sale
            const postApprovalCheck = MakePricingService.validateApprovalPricing(6500, 9200, null);
            expect(postApprovalCheck.allowed).toBe(true);
            expect(postApprovalCheck.error).toBeUndefined();
        });
    });

    describe('UI-Level Pricing and Workflow Checks', () => {
        it('calculates totals correctly when items are unpriced and flags them as awaiting pricing', () => {
            const unpricedCartItems = [
                {
                    product_id: 2205,
                    product_code: '2205',
                    product_name: 'Table Frame 50-4772',
                    quantity: 1,
                    item_cost_price: 0,
                    item_sale_price: null
                }
            ];

            const subtotal = unpricedCartItems.reduce((acc, i) => acc + (i.item_sale_price ? Number(i.item_sale_price) * i.quantity : 0), 0);
            const hasAnySalePrice = unpricedCartItems.some(i => i.item_sale_price !== null && i.item_sale_price !== undefined);

            expect(subtotal).toBe(0);
            expect(hasAnySalePrice).toBe(false);

            // UI validation: Order cannot be finalized without designer pricing
            const validation = MakePricingService.validateApprovalPricing(0, null, null);
            expect(validation.allowed).toBe(false);
            expect(validation.error).toContain('defined sale price');
        });
    });
});

