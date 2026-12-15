import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { assertIsolatedTestPostgresUrl } from '../../electron/runtime-environment';

const connectionString = process.env.TEST_POSTGRES_URL;
const explicitlyApproved = process.env.ALLOW_DISPOSABLE_STAGING_TESTS === 'true';
const postgresDescribe = connectionString && explicitlyApproved ? describe : describe.skip;

postgresDescribe('permission_levels workflow_key migration 095 (PostgreSQL)', () => {
    let admin: Client;

    const migration095Path = path.join(
        process.cwd(),
        'database/truenas/migrations/095_permission_levels_workflow_columns.sql'
    );

    beforeAll(async () => {
        assertIsolatedTestPostgresUrl(connectionString!);
        admin = new Client({ connectionString: connectionString! });
        await admin.connect();

        await admin.query('SELECT pg_advisory_lock(690201014, 795)');
        try {
            await admin.query(`
                CREATE TABLE IF NOT EXISTS public.users (
                    id SERIAL PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE,
                    full_name TEXT
                );

                DROP TABLE IF EXISTS public.permission_levels CASCADE;

                -- Simulate pre-095 legacy permission_levels missing workflow_key & workflow_step
                CREATE TABLE public.permission_levels (
                    id SERIAL PRIMARY KEY,
                    feature_name TEXT NOT NULL,
                    feature_key TEXT NOT NULL UNIQUE,
                    description TEXT,
                    approver_role TEXT,
                    approver_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
                    is_active BOOLEAN NOT NULL DEFAULT TRUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                );

                INSERT INTO public.users (username, full_name)
                VALUES ('approver_one', 'Approver One')
                ON CONFLICT (username) DO NOTHING;

                -- Simulate customized existing row for a PR workflow step lacking workflow_key/step
                INSERT INTO public.permission_levels (feature_name, feature_key, description, approver_role, approver_user_id, is_active)
                VALUES (
                    'PR Store Head Approval',
                    'purchase_requisition_store_head',
                    'Custom store head override',
                    'superadmin',
                    (SELECT id FROM public.users WHERE username = 'approver_one' LIMIT 1),
                    TRUE
                );
            `);
        } finally {
            await admin.query('SELECT pg_advisory_unlock(690201014, 795)');
        }
    });

    beforeEach(async () => {
        // Ensure migration runs cleanly before each assertion check
    });

    afterAll(async () => {
        if (admin) await admin.end();
    });

    it('adds workflow_key and workflow_step idempotently, preserves customized approvers, and supports get-permission-levels sorting', async () => {
        const sql = fs.readFileSync(migration095Path, 'utf-8');

        // Confirm legacy query fails with 42703 before migration
        await expect(
            admin.query('SELECT workflow_key, workflow_step FROM public.permission_levels')
        ).rejects.toMatchObject({ code: '42703' });

        // Apply migration 095 twice (idempotency check)
        await admin.query(sql);
        await admin.query(sql);

        // Verify index exists
        const idxRes = await admin.query(`
            SELECT indexname
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'permission_levels'
              AND indexname = 'idx_permission_levels_workflow'
        `);
        expect(idxRes.rows).toHaveLength(1);

        // Run exact get-permission-levels query with join and workflow sorting
        const rowsRes = await admin.query(`
            SELECT pl.id, pl.feature_name, pl.feature_key, pl.approver_role, pl.approver_user_id,
                   pl.workflow_key, pl.workflow_step, u.username AS approver_username
            FROM public.permission_levels pl
            LEFT JOIN public.users u ON u.id = pl.approver_user_id
            ORDER BY pl.workflow_key ASC NULLS LAST,
                     pl.workflow_step ASC NULLS LAST,
                     pl.feature_name ASC
        `);

        expect(rowsRes.rows.length).toBe(7);

        // Step 1 kept its customized approver_role='superadmin' & approver_user_id, while workflow metadata was backfilled
        const step1 = rowsRes.rows[0];
        expect(step1.feature_key).toBe('purchase_requisition_store_head');
        expect(step1.workflow_key).toBe('purchase_requisition');
        expect(step1.workflow_step).toBe(1);
        expect(step1.approver_role).toBe('superadmin');
        expect(step1.approver_username).toBe('approver_one');

        // Steps 1..7 are strictly ordered
        expect(rowsRes.rows.map((r) => r.workflow_step)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });
});
