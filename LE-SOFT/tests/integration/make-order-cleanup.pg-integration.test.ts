import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { assertIsolatedTestPostgresUrl } from '../../electron/runtime-environment';

const connectionString = process.env.TEST_POSTGRES_URL;
const explicitlyApproved = process.env.ALLOW_DISPOSABLE_STAGING_TESTS === 'true';
const postgresDescribe = connectionString && explicitlyApproved ? describe : describe.skip;

const ISOLATED_CLEANUP_DB = 'lesoft_test_make_cleanup';

postgresDescribe('MAKE historical order transactional cleanup (PostgreSQL)', () => {
    let bootstrapClient: Client;
    let dbClient: Client;

    const cleanupSqlPath = path.join(
        process.cwd(),
        'database/truenas/maintenance/clear_make_orders_tx.sql'
    );

    beforeAll(async () => {
        assertIsolatedTestPostgresUrl(connectionString!);
        bootstrapClient = new Client({ connectionString: connectionString! });
        await bootstrapClient.connect();
        await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_CLEANUP_DB} WITH (FORCE);`);
        await bootstrapClient.query(`CREATE DATABASE ${ISOLATED_CLEANUP_DB};`);

        const parsed = new URL(connectionString!);
        parsed.pathname = `/${ISOLATED_CLEANUP_DB}`;
        dbClient = new Client({ connectionString: parsed.toString() });
        await dbClient.connect();

        const baseline = fs.readFileSync(
            path.join(process.cwd(), 'database/dev/000_local_dev_roles_and_baseline.sql'),
            'utf8'
        );
        await dbClient.query(baseline);
        const mig091 = fs.readFileSync(
            path.join(process.cwd(), 'database/truenas/migrations/091_link_make_orders_to_shipping.sql'),
            'utf8'
        );
        await dbClient.query(mig091);
        const mig095 = fs.readFileSync(
            path.join(process.cwd(), 'database/truenas/migrations/095_permission_levels_workflow_columns.sql'),
            'utf8'
        );
        await dbClient.query(mig095);
        await dbClient.query(`
            INSERT INTO public.companies (name) VALUES ('Cleanup Test Co') ON CONFLICT DO NOTHING;
            INSERT INTO public.user_groups (name, permissions, is_active) VALUES ('Sales', '{"make":true}'::jsonb, TRUE) ON CONFLICT DO NOTHING;
            INSERT INTO public.users (username, password_hash, full_name, role, is_active)
            VALUES ('dev_sales_test', '$2a$10$dummyhashvalue0000000000000000000000000000000000', 'Sales Test', 'salesman', 1)
            ON CONFLICT (username) DO NOTHING;
            INSERT INTO public.products (name, sku, category, quantity)
            VALUES ('Sample Showroom Desk', 'SHOW-001', 'Desks', 10)
            ON CONFLICT DO NOTHING;
            INSERT INTO public.make_product_categories (name, code, is_active)
            VALUES ('Executive Desk', 'EXEC', TRUE)
            ON CONFLICT (name) DO NOTHING;
            INSERT INTO public.make_products (product_code, product_name, category, cost_price, sale_price, is_active)
            VALUES ('DEV-MAKE-001', 'Dev Synthetic Executive Table', 'Executive Desk', 20000, 30000, TRUE)
            ON CONFLICT (product_code) DO NOTHING;
        `);
        // Add shared tables present in TrueNAS production to test selective filtering
        await dbClient.query(`
            CREATE TABLE IF NOT EXISTS public.document_chatter_logs (
                id BIGSERIAL PRIMARY KEY,
                document_type TEXT NOT NULL,
                document_id TEXT NOT NULL,
                action TEXT NOT NULL,
                notes TEXT
            );
            CREATE TABLE IF NOT EXISTS public.field_audit_logs (
                id BIGSERIAL PRIMARY KEY,
                table_name TEXT NOT NULL,
                record_id TEXT NOT NULL,
                action TEXT NOT NULL
            );
        `);
    });

    afterAll(async () => {
        if (dbClient) await dbClient.end();
        if (bootstrapClient) {
            await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_CLEANUP_DB} WITH (FORCE);`);
            await bootstrapClient.end();
        }
    });

    it('clears MAKE order transactions & linked children cleanly while preserving masters, non-MAKE rows, and shared tables', async () => {
        await dbClient.query(`
            INSERT INTO public.make_orders (order_number, furniture_name, quantity, status)
            VALUES ('MAKE-TEST-001', 'Dev Synthetic Executive Table', 2, 'Placed');

            INSERT INTO public.make_order_items (order_id, product_id, product_name, quantity, final_item_price)
            VALUES (
                (SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'),
                (SELECT id FROM public.make_products WHERE product_code = 'DEV-MAKE-001' LIMIT 1),
                'Dev Synthetic Executive Table',
                2,
                50000
            );

            INSERT INTO public.make_order_payments (order_id, amount, payment_method, received_by)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 15000, 'cash', 'dev_sales');

            INSERT INTO public.make_order_updates (order_id, status, stage, note, updated_by)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 'Placed', 'Placed', 'Init', 'dev_sales');

            INSERT INTO public.make_order_versions (order_id, version_number, created_by)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 1, 'dev_sales');

            INSERT INTO public.make_order_approvals (order_id, version_number, action, acted_by, user_role)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 1, 'approved', 'dev_designer', 'furniture_designer');

            INSERT INTO public.make_order_alteration_log (order_id, altered_by, field_name, old_value, new_value)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 'dev_sales', 'quantity', '1', '2');

            INSERT INTO public.make_order_parts (order_id, part_name, quantity)
            VALUES ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 'Top Board', 1);

            INSERT INTO public.bill_shipping (make_order_id, ship_to_name, status)
            VALUES
                ((SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'), 'Order Shipping', 'Pending'),
                (NULL, 'Regular Bill Shipping', 'Delivered');

            INSERT INTO public.shipping_status_log (shipment_id, make_order_id, status, updated_by)
            VALUES (
                (SELECT id FROM public.bill_shipping WHERE ship_to_name = 'Order Shipping' LIMIT 1),
                (SELECT id FROM public.make_orders WHERE order_number = 'MAKE-TEST-001'),
                'Dispatched',
                'dev_admin'
            );

            INSERT INTO public.notifications (title, message, action_path, metadata)
            VALUES
                ('MAKE order update', 'Track', '/make/track', '{"type":"make_order","order_id":1}'::jsonb),
                ('PR Approval Needed', 'Purchase req #1', '/masters/purchase-requisitions', '{"type":"purchase_requisition"}'::jsonb);

            INSERT INTO public.system_audit_log (module, action, entity_type, entity_id, description, performed_by)
            VALUES
                ('MAKE', 'ORDER_CREATED', 'make_order', '1', 'MAKE order created', 'dev_sales'),
                ('MAKE', 'PRODUCT_CREATED', 'make_product', '1', 'Master product preserved', 'dev_designer'),
                ('AUTH', 'LOGIN', 'users', '1', 'User login preserved', 'dev_admin');

            INSERT INTO public.document_chatter_logs (document_type, document_id, action, notes)
            VALUES
                ('make_order', '1', 'NOTE', 'Remove me'),
                ('purchase_requisition', 'PR-1', 'NOTE', 'Preserve me');

            INSERT INTO public.field_audit_logs (table_name, record_id, action)
            VALUES
                ('make_orders', '1', 'UPDATE'),
                ('products', '1', 'UPDATE');
        `);

        const cleanupSql = fs.readFileSync(cleanupSqlPath, 'utf8');
        await dbClient.query(cleanupSql);

        for (const tbl of [
            'make_orders',
            'make_order_items',
            'make_order_payments',
            'make_order_updates',
            'make_order_versions',
            'make_order_approvals',
            'make_order_alteration_log',
            'make_order_parts',
        ]) {
            const r = await dbClient.query(`SELECT count(*)::int AS cnt FROM public.${tbl}`);
            expect(r.rows[0].cnt, `${tbl} must be empty`).toBe(0);
        }

        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.bill_shipping')).rows[0].cnt).toBe(1);
        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.bill_shipping WHERE make_order_id IS NOT NULL')).rows[0].cnt).toBe(0);
        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.shipping_status_log WHERE make_order_id IS NOT NULL')).rows[0].cnt).toBe(0);

        const notifs = await dbClient.query('SELECT title FROM public.notifications');
        expect(notifs.rows.map((r) => r.title)).toEqual(['PR Approval Needed']);

        const audits = await dbClient.query('SELECT entity_type FROM public.system_audit_log ORDER BY id');
        expect(audits.rows.map((r) => r.entity_type)).toEqual(['make_product', 'users']);

        const chatter = await dbClient.query('SELECT document_type FROM public.document_chatter_logs');
        expect(chatter.rows.map((r) => r.document_type)).toEqual(['purchase_requisition']);

        const fields = await dbClient.query('SELECT table_name FROM public.field_audit_logs');
        expect(fields.rows.map((r) => r.table_name)).toEqual(['products']);

        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.make_products')).rows[0].cnt).toBeGreaterThanOrEqual(1);
        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.products')).rows[0].cnt).toBeGreaterThanOrEqual(1);
        expect((await dbClient.query('SELECT count(*)::int AS cnt FROM public.users')).rows[0].cnt).toBeGreaterThanOrEqual(1);
    });
});
