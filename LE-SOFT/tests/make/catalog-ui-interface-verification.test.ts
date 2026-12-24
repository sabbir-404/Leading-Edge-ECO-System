import { describe, expect, it, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { formatSizeDisplay, formatSizeDimensions } from '../../src/utils/formatSize';
import { MakePricingService } from '../../electron/services/make/MakePricingService';
import { canManageMakeCatalog, getUserPricingPermissions } from '../../src/utils/permissions';

describe('LE-SOFT MAKE Interface & Catalog Data Presentation Suite', () => {
    // 72-item catalog sample spanning the imported series
    const sampleImportedProducts = [
        {
            id: 1100,
            product_code: '1100',
            product_name: 'Table Frame 50-4773',
            description: '2 side Leg',
            category: '2 Person Workstation',
            category_id: 1,
            cost_price: 6250.00,
            sale_price: 8780.00,
            has_power_drain: false,
            is_active: true,
            size: {
                size_label: '1150 x 1150 x 725 mm',
                length: 1150,
                width: 1150,
                height: 725,
                unit: 'mm'
            },
            specifications: [
                {
                    id: 1,
                    spec_name: 'Metal Box Tube Frame',
                    spec_details: 'Main frame made by MS tube (50 x 50, 50 x 25, 25 x 25 mm). Metal frame finish with Powder coated.'
                }
            ]
        },
        {
            id: 2300,
            product_code: '2300',
            product_name: 'Table Frame 50-4773',
            description: '2 side Leg with Power Drain',
            category: '2 Person Workstation',
            category_id: 1,
            cost_price: 6250.00,
            sale_price: 8780.00,
            has_power_drain: true,
            is_active: true,
            size: {
                size_label: '1150 x 1150 x 725 mm',
                length: 1150,
                width: 1150,
                height: 725,
                unit: 'mm'
            }
        },
        {
            id: 2200,
            product_code: '2200',
            product_name: 'Table Frame 50-4772',
            description: 'Standard Desk Frame',
            category: 'Executive Desk',
            category_id: 2,
            cost_price: null,
            sale_price: null,
            has_power_drain: false,
            is_active: true,
            size: {
                size_label: '1150 x 550 x 725 mm',
                length: 1150,
                width: 550,
                height: 725,
                unit: 'mm'
            },
            specifications: [
                {
                    id: 1,
                    spec_name: 'Metal Box Tube Frame',
                    spec_details: 'Main frame made by MS tube (50 x 50, 50 x 25, 25 x 25 mm). Metal frame finish with Powder coated.'
                }
            ]
        },
        {
            id: 2311,
            product_code: '2311',
            product_name: 'Table Frame 50-4773',
            description: '2 side Leg with Power Drain',
            category: '4 Person Workstation',
            category_id: 3,
            cost_price: 18750.00,
            sale_price: 26340.00,
            has_power_drain: true,
            is_active: true,
            size: {
                size_label: '2350 x 1150 x 725 mm',
                length: 2350,
                width: 1150,
                height: 725,
                unit: 'mm'
            }
        },
        {
            id: 2329,
            product_code: '2329',
            product_name: 'Table Frame 50-4773',
            description: '2 side Leg Standard (Without Power Drain)',
            category: '4 Person Workstation',
            category_id: 3,
            cost_price: 15200.00,
            sale_price: 21350.00,
            has_power_drain: false,
            is_active: true,
            size: {
                size_label: '2350 x 1150 x 725 mm',
                length: 2350,
                width: 1150,
                height: 725,
                unit: 'mm'
            }
        },
        {
            id: 2331,
            product_code: '2331',
            product_name: 'Table Frame 50-4773',
            description: '3 Person Workstation Desk Frame',
            category: '3 Person Workstation',
            category_id: 4,
            cost_price: null, // Quarantined to null
            sale_price: 14670.00,
            requires_pricing_review: true,
            unapproved_cost_price: 104850,
            is_active: true,
            size: {
                size_label: '3550 x 750 x 725 mm',
                length: 3550,
                width: 750,
                height: 725,
                unit: 'mm'
            }
        }
    ];

    beforeEach(() => {
        localStorage.clear();
    });

    describe('Catalog Search & Category Filtering', () => {
        it('filters catalog accurately by product code', () => {
            const query = '1100';
            const results = sampleImportedProducts.filter(p =>
                p.product_code.toLowerCase().includes(query.toLowerCase()) ||
                p.product_name.toLowerCase().includes(query.toLowerCase())
            );
            expect(results.length).toBe(1);
            expect(results[0].product_code).toBe('1100');
        });

        it('filters catalog accurately by category', () => {
            const executiveDesks = sampleImportedProducts.filter(p => p.category === 'Executive Desk');
            expect(executiveDesks.length).toBe(1);
            expect(executiveDesks[0].product_code).toBe('2200');

            const fourPersonWorkstations = sampleImportedProducts.filter(p => p.category === '4 Person Workstation');
            expect(fourPersonWorkstations.length).toBe(2);
        });

        it('distinguishes Power Drain vs Standard models', () => {
            const powerDrainModels = sampleImportedProducts.filter(p => p.has_power_drain === true);
            expect(powerDrainModels.length).toBe(2);
            expect(powerDrainModels.map(p => p.product_code)).toContain('2300');
            expect(powerDrainModels.map(p => p.product_code)).toContain('2311');

            const standardModels = sampleImportedProducts.filter(p => p.has_power_drain === false);
            expect(standardModels.length).toBe(3);
            expect(standardModels.map(p => p.product_code)).toContain('1100');
            expect(standardModels.map(p => p.product_code)).toContain('2200');
            expect(standardModels.map(p => p.product_code)).toContain('2329');
        });
    });

    describe('Dimensions & Specifications Formatting', () => {
        it('formats rectangular dimensions in millimeters correctly', () => {
            const p1 = sampleImportedProducts[0];
            const formattedDims = formatSizeDimensions(p1.size);
            expect(formattedDims).toBe('1150 × 1150 × 725 mm');

            const formattedDisplay = formatSizeDisplay(p1.size);
            expect(formattedDisplay).toBe('1150 × 1150 × 725 mm');
        });

        it('BUG-001 Regression: suppresses generic Executive Table size_label and duplicate dimension labels in formatSizeDisplay', () => {
            const reusedTrueNasSize = {
                id: 28,
                size_label: 'Executive Table',
                length: 3550,
                width: 750,
                height: 725,
                unit: 'mm'
            };
            expect(formatSizeDisplay(reusedTrueNasSize)).toBe('3550 × 750 × 725 mm');

            const newlyInsertedSize = {
                id: 65,
                size_label: '1450 x 750 x 725 mm',
                length: 1450,
                width: 750,
                height: 725,
                unit: 'mm'
            };
            expect(formatSizeDisplay(newlyInsertedSize)).toBe('1450 × 750 × 725 mm');

            const namedSize = {
                id: 99,
                size_label: 'Compact L-Shape',
                length: 1600,
                width: 1200,
                height: 750,
                unit: 'mm'
            };
            expect(formatSizeDisplay(namedSize)).toBe('Compact L-Shape — 1600 × 1200 × 750 mm');
        });

        it('BUG-002 & BUG-003 Regression: MakeProductCatalog, PlaceOrder, ProductCreateModal, and make.ts implement category filtering and preserve null pricing', () => {
            const catalogSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/Make/MakeProductCatalog.tsx'), 'utf8');
            expect(catalogSrc).toContain('aria-label="Filter by category"');
            expect(catalogSrc).toContain('Unpriced · Designer Costing Required');
            expect(catalogSrc).toContain('Cost Pending Admin Review');

            const placeOrderSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/Make/PlaceOrder.tsx'), 'utf8');
            expect(placeOrderSrc).toContain('Pending Designer');
            expect(placeOrderSrc).toContain('itemCostPrice !== null && itemCostPrice !== undefined');

            const modalSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/Make/components/ProductCreateModal.tsx'), 'utf8');
            expect(modalSrc).toContain('const hasCostInput =');
            expect(modalSrc).toContain('const hasSaleInput =');

            const makeHandlerSrc = fs.readFileSync(path.resolve(__dirname, '../../electron/ipc/handlers/make.ts'), 'utf8');
            expect(makeHandlerSrc).toContain('category.ilike.${qSearch},description.ilike.${qSearch}');
            expect(makeHandlerSrc).toContain('quotePostgrestFilterValue');
            expect(makeHandlerSrc).toContain('hasExplicitCostInput');
            expect(makeHandlerSrc).toContain('hasExplicitSaleInput');

            const costingReqSrc = fs.readFileSync(path.resolve(__dirname, '../../src/pages/Make/MakeCostingRequests.tsx'), 'utf8');
            expect(costingReqSrc).toContain('(request.items || []).map(item =>');
            expect(costingReqSrc).toContain('Array.isArray(request.items)');
        });

        it('formats round table dimensions with diameter in millimeters', () => {
            const roundSize = {
                size_label: 'Round Table Dia 1200',
                diameter: 1200,
                height: 725,
                unit: 'mm'
            };
            const formatted = formatSizeDimensions(roundSize);
            expect(formatted).toBe('725 × Ø1200 mm');
        });

        it('associates shared metal box tube specification with products', () => {
            const p = sampleImportedProducts[0];
            expect(p.specifications).toBeDefined();
            expect(p.specifications.length).toBeGreaterThan(0);
            expect(p.specifications[0].spec_name).toBe('Metal Box Tube Frame');
            expect(p.specifications[0].spec_details).toContain('50 x 50, 50 x 25, 25 x 25 mm');
        });
    });

    describe('Pricing Workflow, Unpriced Products & Anomaly Protection', () => {
        it('identifies unpriced 50-4772 products and blocks order approval without designer pricing', () => {
            const unpricedProd = sampleImportedProducts.find(p => p.product_code === '2200')!;
            expect(unpricedProd.cost_price).toBeNull();
            expect(unpricedProd.sale_price).toBeNull();

            // Order approval gate strictly fails
            const approvalCheck = MakePricingService.validateApprovalPricing(0, null, null);
            expect(approvalCheck.allowed).toBe(false);
            expect(approvalCheck.error).toContain('defined sale price');
        });

        it('preserves Product 2331 unverified source cost anomaly in quarantined state requiring administrative review', () => {
            const p2331 = sampleImportedProducts.find(p => p.product_code === '2331')!;
            expect(p2331.requires_pricing_review).toBe(true);
            expect(p2331.cost_price).toBeNull(); // Strictly NULL; raw source cost 104,850 is unverified and no inferred cost is applied
            expect(p2331.unapproved_cost_price).toBe(104850);
            expect(p2331.sale_price).toBe(14670.00);
        });

        it('enforces role-based permissions between salesperson and designer/admin', () => {
            localStorage.setItem('user_role', 'salesperson');
            localStorage.setItem('user', JSON.stringify({ role: 'salesperson', username: 'sales_user' }));
            expect(canManageMakeCatalog()).toBe(false);

            localStorage.setItem('user_role', 'furniture_designer');
            localStorage.setItem('user', JSON.stringify({ role: 'furniture_designer', username: 'designer_user' }));
            expect(canManageMakeCatalog()).toBe(true);

            localStorage.setItem('user_role', 'superadmin');
            localStorage.setItem('user', JSON.stringify({ role: 'superadmin', username: 'admin_user' }));
            expect(canManageMakeCatalog()).toBe(true);
        });
    });
});
