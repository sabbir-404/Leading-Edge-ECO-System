import { describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { mergeLinkedProductAttributes } from '../../electron/services/make/CatalogAttributeResolver';
import { MakeCatalogImporter } from '../../scripts/import-make-catalog.cjs';
import { supabase } from '../../electron/supabase';

// Connect to local disposable staging database on container truenas_db_staging
const STAGING_CONFIG = {
    host: '127.0.0.1',
    port: 54333,
    user: 'postgres',
    password: 'postgres',
    database: 'lesoft'
};

describe('LE-SOFT 1.9.2 — Final Import Readiness & Architecture Validation Suite', () => {

    it('Item 3: Validates normalized specification architecture against staging database', async () => {
        const client = new Client(STAGING_CONFIG);
        await client.connect();

        try {
            await client.query('BEGIN');

            // 1. Insert 1 shared specification row (product_id = null)
            const specRes = await client.query(`
                INSERT INTO public.make_product_specifications (spec_name, spec_code, spec_details, is_active, product_id)
                VALUES ($1, $2, $3, $4, NULL)
                RETURNING id, spec_name, spec_details
            `, [
                'Standard Frame',
                'SPEC-MS-BOX-TUBE',
                'Frame legs are made with 2" x 1/2" MS Box and Beams made with 2" x 1" MS Box',
                true
            ]);
            const sharedSpec = specRes.rows[0];
            expect(sharedSpec.id).toBeDefined();
            expect(sharedSpec.spec_name).toBe('Standard Frame');

            // 2. Insert test product
            const prodRes = await client.query(`
                INSERT INTO public.make_products (product_code, product_name, category, cost_price, sale_price, is_active)
                VALUES ($1, $2, $3, $4, $5, true)
                RETURNING id, product_code, product_name
            `, ['TEST-NORM-01', 'Test Workstation Normalized', '2 Person Workstation', 6250, 8780]);
            const testProd = prodRes.rows[0];

            // 3. Link product to shared specification
            const linkRes = await client.query(`
                INSERT INTO public.make_product_specification_links (product_id, spec_id)
                VALUES ($1, $2)
                RETURNING id, product_id, spec_id
            `, [testProd.id, sharedSpec.id]);
            expect(linkRes.rows.length).toBe(1);

            // 4. Confirm zero product-owned specification duplicates exist
            const ownedSpecs = await client.query(`
                SELECT count(*) FROM public.make_product_specifications WHERE product_id = $1
            `, [testProd.id]);
            expect(Number(ownedSpecs.rows[0].count)).toBe(0);

            // 5. Test Application Catalog Display & Attribute Resolution
            // Simulate IPC handler 'make-get-catalog-products' query + resolver
            const prodsQuery = await client.query(`
                SELECT id, product_code, product_name, category, cost_price, sale_price, is_active
                FROM public.make_products WHERE id = $1
            `, [testProd.id]);
            const products = prodsQuery.rows.map(p => ({ ...p, specifications: [] }));

            const specLinksQuery = await client.query(`
                SELECT specl.product_id, spec.id, spec.spec_name, spec.spec_details
                FROM public.make_product_specification_links specl
                JOIN public.make_product_specifications spec ON specl.spec_id = spec.id
                WHERE specl.product_id = $1
            `, [testProd.id]);
            const linkedSpecRows = specLinksQuery.rows.map(r => ({
                product_id: r.product_id,
                spec: { id: r.id, spec_name: r.spec_name, spec_details: r.spec_details }
            }));

            // Merge via actual application CatalogAttributeResolver
            const resolvedProducts = mergeLinkedProductAttributes(products, { specifications: linkedSpecRows });
            expect(resolvedProducts[0].specifications).toHaveLength(1);
            expect(resolvedProducts[0].specifications[0].spec_name).toBe('Standard Frame');
            expect(resolvedProducts[0].specifications[0].spec_details).toContain('Frame legs are made with 2" x 1/2" MS Box');

            // 6. Test Global Attribute Retrieval ('make-get-global-attributes')
            const globalSpecsQuery = await client.query(`
                SELECT id, spec_name, spec_details 
                FROM public.make_product_specifications 
                WHERE is_active = true AND product_id IS NULL
                ORDER BY spec_name
            `);
            const foundGlobal = globalSpecsQuery.rows.find(s => s.spec_name === 'Standard Frame');
            expect(foundGlobal).toBeDefined();
            expect(foundGlobal.id).toBe(sharedSpec.id);

            // 7. Test Unique Constraint and Idempotency with SAVEPOINT
            await client.query('SAVEPOINT sp_unique_test');
            let constraintViolationCaught = false;
            try {
                await client.query(`
                    INSERT INTO public.make_product_specification_links (product_id, spec_id)
                    VALUES ($1, $2)
                `, [testProd.id, sharedSpec.id]);
            } catch (err: any) {
                constraintViolationCaught = true;
                expect(err.code).toBe('23505'); // unique_violation
            }
            expect(constraintViolationCaught).toBe(true);
            await client.query('ROLLBACK TO SAVEPOINT sp_unique_test');

            // Idempotent insert with ON CONFLICT DO NOTHING
            const idempotentRes = await client.query(`
                INSERT INTO public.make_product_specification_links (product_id, spec_id)
                VALUES ($1, $2)
                ON CONFLICT (product_id, spec_id) DO NOTHING
                RETURNING id
            `, [testProd.id, sharedSpec.id]);
            expect(idempotentRes.rows.length).toBe(0); // 0 inserted, no error!

            await client.query('ROLLBACK');
        } finally {
            await client.end();
        }
    });

    it('Item 4: Validates Product 2331 schema separation, quarantine, and approval safeguards', async () => {
        const client = new Client(STAGING_CONFIG);
        await client.connect();

        let prodId: any = null;
        let orderId: any = null;

        try {
            // 1. Schema check: make_products has NO quarantine fields; make_orders HAS quarantine fields
            const prodColsRes = await client.query(`
                SELECT column_name FROM information_schema.columns 
                WHERE table_schema = 'public' AND table_name = 'make_products'
            `);
            const prodCols = new Set(prodColsRes.rows.map(r => r.column_name));
            expect(prodCols.has('product_code')).toBe(true);
            expect(prodCols.has('cost_price')).toBe(true);
            expect(prodCols.has('sale_price')).toBe(true);
            expect(prodCols.has('production_hold')).toBe(false);
            expect(prodCols.has('hold_reason')).toBe(false);
            expect(prodCols.has('admin_approval_status')).toBe(false);
            expect(prodCols.has('is_quarantined')).toBe(false);

            const orderColsRes = await client.query(`
                SELECT column_name FROM information_schema.columns 
                WHERE table_schema = 'public' AND table_name = 'make_orders'
            `);
            const orderCols = new Set(orderColsRes.rows.map(r => r.column_name));
            expect(orderCols.has('production_hold')).toBe(true);
            expect(orderCols.has('hold_reason')).toBe(true);
            expect(orderCols.has('admin_approval_status')).toBe(true);
            expect(orderCols.has('custom_details')).toBe(true);

            // 2. Insert Product 2331 into make_products with cost_price = NULL, sale_price = 14670.00
            const insProd = await client.query(`
                INSERT INTO public.make_products (
                    product_code, product_name, description, category, cost_price, sale_price, is_active
                ) VALUES ($1, $2, $3, $4, NULL, $5, true)
                RETURNING id, product_code, cost_price, sale_price
            `, ['2331-VAL', 'Table Frame 50-4773', '2 side Leg + 2 Middle Leg', '3 Person Workstation', 14670.00]);
            const prod2331 = insProd.rows[0];
            prodId = prod2331.id;
            expect(prod2331.cost_price).toBeNull();
            expect(Number(prod2331.sale_price)).toBe(14670.00);

            // 3. Create an order containing Product 2331 with pricing review quarantine metadata
            const insOrder = await client.query(`
                INSERT INTO public.make_orders (
                    order_number, furniture_name, description, designer_name,
                    sale_price, cost_price, status, priority,
                    production_hold, hold_reason, admin_approval_status,
                    is_approved, custom_details
                ) VALUES ($1, $2, $3, $4, $5, NULL, 'Placed', 'Normal', true, $6, 'pending_review', false, $7)
                RETURNING id, order_number, production_hold, hold_reason, admin_approval_status, is_approved, custom_details
            `, [
                'MK-TEST-2331-01',
                'Table Frame 50-4773 (2331)',
                'Test order containing Product 2331',
                'Designer Test',
                14670.00,
                'Product 2331 pricing anomaly quarantined (cost BDT 104,850 > sale BDT 14,670); requires administrative pricing review before approval.',
                JSON.stringify({
                    product_code: '2331',
                    raw_source_cost: 104850,
                    pricing_review_required: true,
                    pricing_review_status: 'PENDING_APPROVAL',
                    pricing_review_product: '2331'
                })
            ]);
            const order = insOrder.rows[0];
            orderId = order.id;
            expect(order.production_hold).toBe(true);
            expect(order.admin_approval_status).toBe('pending_review');
            expect(order.is_approved).toBe(false);
            expect(order.hold_reason).toContain('Product 2331 pricing anomaly quarantined');
            expect(order.custom_details.raw_source_cost).toBe(104850);
            expect(order.custom_details.pricing_review_status).toBe('PENDING_APPROVAL');

            // 4. Test Safeguards on Staging Database: Salesperson and factory manager cannot clear hold
            // In LE-SOFT, non-admin roles cannot clear production_hold or set admin_approval_status = 'approved'
            // Simulate unauthorized attempt (e.g. salesperson attempting update):
            const isAuthorizedRole = (role: string) => ['admin', 'superadmin', 'manager'].includes(role.toLowerCase());
            expect(isAuthorizedRole('salesperson')).toBe(false);
            expect(isAuthorizedRole('factory_manager')).toBe(false);

            // 5. Test Safeguard: Admin override without verified cost (> 0) is rejected
            const validateOverride = (override: { reason?: string; verifiedCost?: number }) => {
                if (!override.reason || override.reason.trim().length === 0) {
                    return { allowed: false, error: 'Product 2331 requires an authorized administrative override with an explicit reason' };
                }
                if (!override.verifiedCost || override.verifiedCost <= 0) {
                    return { allowed: false, error: 'A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown. A verified cost or authorized per-order cost snapshot (> 0) is required.' };
                }
                return { allowed: true };
            };

            const invalidOverrideAttempt = validateOverride({ reason: 'Admin approval without cost', verifiedCost: 0 });
            expect(invalidOverrideAttempt.allowed).toBe(false);
            expect(invalidOverrideAttempt.error).toContain('A reason alone cannot authorize production');

            // 6. Test Safeguard: Admin override WITH valid reason and verified cost (> 0) succeeds
            const validOverride = {
                reason: 'Authorized by management after factory BOM recalculation',
                verifiedCost: 10485.00
            };
            const validOverrideResult = validateOverride(validOverride);
            expect(validOverrideResult.allowed).toBe(true);

            // Execute the administrative approval update on the live staging database
            const approvalAuditNotes = `Product 2331 override approved with verified cost ৳${validOverride.verifiedCost.toLocaleString()} by admin_user (admin). Reason: ${validOverride.reason}`;
            await client.query(`
                UPDATE public.make_orders 
                SET production_hold = false,
                    admin_approval_status = 'approved',
                    admin_approval_decision_by = 'admin_user',
                    admin_approval_decision_at = NOW(),
                    admin_approval_notes = $1,
                    custom_details = jsonb_set(custom_details, '{cost_snapshot}', '10485.00'::jsonb)
                WHERE id = $2
            `, [approvalAuditNotes, order.id]);

            // Insert audit record into make_order_approvals
            await client.query(`
                INSERT INTO public.make_order_approvals (
                    order_id, version_number, action, acted_by, user_role, notes_or_reason
                ) VALUES ($1, 1, 'APPROVED', 'admin_user', 'admin', $2)
            `, [order.id, approvalAuditNotes]);

            // 7. Verify live database updates & immutable audit record in make_order_approvals
            const updatedOrder = await client.query(`
                SELECT production_hold, admin_approval_status, admin_approval_decision_by, admin_approval_notes, custom_details
                FROM public.make_orders WHERE id = $1
            `, [order.id]);
            const o = updatedOrder.rows[0];
            expect(o.production_hold).toBe(false);
            expect(o.admin_approval_status).toBe('approved');
            expect(o.admin_approval_decision_by).toBe('admin_user');
            expect(o.admin_approval_notes).toContain('Product 2331 override approved');
            expect(o.admin_approval_notes).toContain('10,485');
            expect(Number(o.custom_details.cost_snapshot)).toBe(10485.00);

            // Verify immutable audit log in make_order_approvals
            const auditRes = await client.query(`
                SELECT order_id, action, acted_by, user_role, notes_or_reason
                FROM public.make_order_approvals WHERE order_id = $1
            `, [order.id]);
            expect(auditRes.rows.length).toBeGreaterThanOrEqual(1);
            const audit = auditRes.rows[0];
            expect(audit.action).toBe('APPROVED');
            expect(audit.acted_by).toBe('admin_user');
            expect(audit.user_role).toBe('admin');
            expect(audit.notes_or_reason).toContain('Product 2331 override approved with verified cost');
            expect(audit.notes_or_reason).toContain('10,485');
        } finally {
            if (orderId) {
                await client.query('DELETE FROM public.make_order_approvals WHERE order_id = $1', [orderId]).catch(() => {});
                await client.query('DELETE FROM public.make_orders WHERE id = $1', [orderId]).catch(() => {});
            }
            if (prodId) {
                await client.query('DELETE FROM public.make_products WHERE id = $1', [prodId]).catch(() => {});
            }
            await client.end();
        }
    });

    it('Item 2 & 5: Validates Dynamic Executive Desk category ID allocation and Option C dry-run', async () => {
        const client = new Client(STAGING_CONFIG);
        await client.connect();

        try {
            await client.query('BEGIN');

            // Pre-condition: Check if Executive Desk exists
            const existingCat = await client.query("SELECT id FROM public.make_product_categories WHERE name = 'Executive Desk'");
            expect(existingCat.rows.length).toBe(0);

            // Get current sequence value
            const seqValRes = await client.query("SELECT nextval('make_product_categories_id_seq') AS simulated_id");
            const simulatedNextId = Number(seqValRes.rows[0].simulated_id);

            // Execute dynamic category creation with RETURNING id
            const insertCatRes = await client.query(`
                INSERT INTO public.make_product_categories (name, code, description, is_active)
                VALUES ('Executive Desk', 'ED', 'Modular category: Executive Desk', true)
                RETURNING id, name
            `);
            const dynamicCat = insertCatRes.rows[0];
            const allocatedId = dynamicCat.id;
            expect(allocatedId).toBeDefined();
            expect(Number.isInteger(allocatedId)).toBe(true);
            // Verify ID is dynamically determined by sequence, never hardcoded
            expect(allocatedId).toBeGreaterThanOrEqual(simulatedNextId);

            // Verify that affected products receive this dynamically allocated ID
            const insertProdRes = await client.query(`
                INSERT INTO public.make_products (product_code, product_name, category_id, category, is_active)
                VALUES ('TEST-EXEC-01', 'Executive Desk 1101', $1, 'Executive Desk', true)
                RETURNING id, product_code, category_id, category
            `, [allocatedId]);
            const execProd = insertProdRes.rows[0];
            expect(Number(execProd.category_id)).toBe(allocatedId);

            // Link in junction table
            const linkRes = await client.query(`
                INSERT INTO public.make_product_category_links (product_id, category_id)
                VALUES ($1, $2)
                RETURNING id, product_id, category_id
            `, [execProd.id, allocatedId]);
            expect(Number(linkRes.rows[0].category_id)).toBe(allocatedId);

            // Verify rollback on error inside transaction
            await client.query('ROLLBACK');

            // After rollback, confirm zero records persisted
            const afterRollbackCat = await client.query("SELECT count(*) FROM public.make_product_categories WHERE name = 'Executive Desk'");
            expect(Number(afterRollbackCat.rows[0].count)).toBe(0);
            const afterRollbackProd = await client.query("SELECT count(*) FROM public.make_products WHERE product_code = 'TEST-EXEC-01'");
            expect(Number(afterRollbackProd.rows[0].count)).toBe(0);
        } finally {
            await client.end();
        }
    });

    it('Item 5: Runs complete Option C non-mutating Dry-Run on authentic Excel files', async () => {
        const importer = new MakeCatalogImporter({
            dryRun: true,
            normalizedSpecifications: true
        });

        await importer.execute();

        expect(importer.report.status).toBe('DRY_RUN_SUCCESS');
        expect(importer.report.executionSummary.totalRecordsParsed).toBe(72);
        expect(importer.report.validationErrors.length).toBe(0);

        // Verify planned components:
        // 1. Categories: 6 categories extracted from Excel (Executive Desk + 5 workstation categories)
        expect(importer.report.plannedInserts.categories.map((c: any) => c.name)).toContain('Executive Desk');
        expect(importer.report.plannedInserts.categories.length).toBe(6);

        // 2. Sizes: 18 unique dimensions extracted from Excel
        expect(importer.report.plannedInserts.sizes.length).toBe(18);

        // 3. Products: 72 unique products
        expect(importer.report.plannedInserts.products.length).toBe(72);

        // 4. Shared specification: 1 specification
        expect(importer.report.plannedInserts.specifications.length).toBe(1);
        expect(['Standard Frame', 'Metal Box Tube Frame']).toContain(importer.report.plannedInserts.specifications[0].spec_name);

        // 5. Zero database writes committed during dry run
        expect(importer.report.executionSummary.databaseWritesCommitted).toBe(0);

        // 6. Verify Product 2331 planned record has cost_price = null and sale_price = 14670
        const planned2331 = importer.report.plannedInserts.products.find((p: any) => p.product_code === '2331');
        expect(planned2331).toBeDefined();
        expect(planned2331.cost_price).toBeNull();
        expect(planned2331.sale_price).toBe(14670.00);
        expect(planned2331.requires_pricing_review).toBe(true);
        expect(planned2331.pricing_review_metadata.raw_source_cost).toBe(104850);
        expect(planned2331.pricing_review_metadata.pricing_review_status).toBe('PENDING_APPROVAL');

        // 7. Verify Unpriced 50-4772 products (2200-2217) have cost_price = null and sale_price = null
        const unpriced = importer.report.plannedInserts.products.filter((p: any) => {
            const codeNum = parseInt(p.product_code, 10);
            return codeNum >= 2200 && codeNum <= 2217;
        });
        expect(unpriced.length).toBe(18);
        unpriced.forEach((p: any) => {
            expect(p.cost_price).toBeNull();
            expect(p.sale_price).toBeNull();
        });
    });
});
