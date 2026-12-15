import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { assertIsolatedTestPostgresUrl } from '../../electron/runtime-environment';

const connectionString = process.env.TEST_POSTGRES_URL;
const explicitlyApproved = process.env.ALLOW_DISPOSABLE_STAGING_TESTS === 'true';
const postgresDescribe = connectionString && explicitlyApproved ? describe : describe.skip;

const ISOLATED_QUOT_DB = 'lesoft_test_quotation_parity';

postgresDescribe('Quotation Builder migration 096 & trigger integrity (PostgreSQL)', () => {
    let bootstrapClient: Client;
    let dbClient: Client;

    beforeAll(async () => {
        assertIsolatedTestPostgresUrl(connectionString!);
        bootstrapClient = new Client({ connectionString: connectionString! });
        await bootstrapClient.connect();
        await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_QUOT_DB} WITH (FORCE);`);
        await bootstrapClient.query(`CREATE DATABASE ${ISOLATED_QUOT_DB};`);

        const parsed = new URL(connectionString!);
        parsed.pathname = `/${ISOLATED_QUOT_DB}`;
        dbClient = new Client({ connectionString: parsed.toString() });
        await dbClient.connect();

        // Start from legacy pre-096 schema (010_quotation_module + minimal users/customers) to test upgrade safety
        await dbClient.query(`
            CREATE TABLE IF NOT EXISTS public.users (id SERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE);
            CREATE TABLE IF NOT EXISTS public.billing_customers (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
        `);
        const legacyQuotSql = fs.readFileSync(
            path.join(process.cwd(), 'supabase/migrations/010_quotation_module.sql'),
            'utf8'
        );
        await dbClient.query(legacyQuotSql);
    });

    afterAll(async () => {
        if (dbClient) await dbClient.end();
        if (bootstrapClient) {
            await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_QUOT_DB} WITH (FORCE);`);
            await bootstrapClient.end();
        }
    });

    it('applies migration 096 idempotently, generates sequential Q-YYYY-NNN numbers, computes item amounts, and cascades deletes', async () => {
        const mig096 = fs.readFileSync(
            path.join(process.cwd(), 'database/truenas/migrations/096_quotation_builder_parity.sql'),
            'utf8'
        );
        // Apply twice for idempotency check
        await dbClient.query(mig096);
        await dbClient.query(mig096);

        await dbClient.query(`INSERT INTO public.users (username) VALUES ('sales_user_1') ON CONFLICT DO NOTHING;`);

        const q1 = await dbClient.query(`
            INSERT INTO public.quotations (
                quote_number, customer_name, fitting_charge, delivery_charge,
                discount_type, discount_value, discount, advance_type, advance_value,
                grand_total, created_by_user_id, display_settings
            )
            VALUES (
                '', 'Client One', 1000, 2000,
                'percent', 10, 3000, 'percent', 80,
                30000, (SELECT id FROM public.users WHERE username = 'sales_user_1'),
                '{"showSubtotal":true,"showUnit":true}'::jsonb
            )
            RETURNING id, quote_number, source;
        `);
        expect(q1.rows[0].quote_number).toMatch(/^Q-\d{4}-001$/);
        expect(q1.rows[0].source).toBe('desktop');

        const q2 = await dbClient.query(`
            INSERT INTO public.quotations (quote_number, customer_name, grand_total)
            VALUES ('', 'Client Two', 15000)
            RETURNING id, quote_number;
        `);
        expect(q2.rows[0].quote_number).toMatch(/^Q-\d{4}-002$/);

        const itemRes = await dbClient.query(`
            INSERT INTO public.quotation_items (quotation_id, sl_no, item_name, specification, unit, quantity, rate, product_source)
            VALUES ($1, 1, 'Workstation', 'Model No: W-10', 'pcs', 3, 10000, 'make')
            RETURNING amount::numeric AS amount;
        `, [q1.rows[0].id]);
        expect(Number(itemRes.rows[0].amount)).toBe(30000);

        // Cascade delete clears child items cleanly
        await dbClient.query(`DELETE FROM public.quotations WHERE id = $1`, [q1.rows[0].id]);
        const orphanItems = await dbClient.query(`SELECT count(*)::int AS cnt FROM public.quotation_items WHERE quotation_id = $1`, [q1.rows[0].id]);
        expect(orphanItems.rows[0].cnt).toBe(0);
    });
});
