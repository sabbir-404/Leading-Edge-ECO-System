import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import fs from 'fs';
import path from 'path';
import { assertIsolatedTestPostgresUrl } from '../../electron/runtime-environment';

const connectionString = process.env.TEST_POSTGRES_URL;
const explicitlyApproved = process.env.ALLOW_DISPOSABLE_STAGING_TESTS === 'true';
const postgresDescribe = connectionString && explicitlyApproved ? describe : describe.skip;

const ISOLATED_AUTH_DB = 'lesoft_test_shared_auth';

postgresDescribe('Shared Desktop <-> Portal Authentication & Role Parity (PostgreSQL)', () => {
    let bootstrapClient: Client;
    let dbClient: Client;

    beforeAll(async () => {
        assertIsolatedTestPostgresUrl(connectionString!);
        bootstrapClient = new Client({ connectionString: connectionString! });
        await bootstrapClient.connect();
        await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_AUTH_DB} WITH (FORCE);`);
        await bootstrapClient.query(`CREATE DATABASE ${ISOLATED_AUTH_DB};`);

        const parsed = new URL(connectionString!);
        parsed.pathname = `/${ISOLATED_AUTH_DB}`;
        dbClient = new Client({ connectionString: parsed.toString() });
        await dbClient.connect();

        for (const rel of [
            'database/dev/000_local_dev_roles_and_baseline.sql',
            'database/postgresql/migrations/007_transitional_postgrest_security.sql',
            'database/postgresql/migrations/008_scoped_admin_rpcs.sql',
            'database/postgresql/migrations/009_complete_supabase_replacement.sql',
            'database/dev/010_local_dev_portal_rpc.sql',
        ]) {
            const sql = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
            await dbClient.query(sql);
        }

        await dbClient.query(`
            INSERT INTO public.user_groups (name, permissions, is_active) VALUES
                ('Super Group', '{"all":true}'::jsonb, TRUE),
                ('Sales Group', '{"make":true,"read_make":true,"write_make":true,"quotations":true,"read_quotation":true,"write_quotation":true}'::jsonb, TRUE),
                ('Auditor Group', '{"make":true,"read_make":true,"write_make":false,"read_quotation":true,"write_quotation":false}'::jsonb, TRUE),
                ('Disabled Group', '{"make":true}'::jsonb, FALSE);

            INSERT INTO public.users (username, password_hash, full_name, role, group_id, email, is_active) VALUES
                ('auth_super', le_portal_private.erp_hash_password('SupPass!2026'), 'Super Admin', 'superadmin', (SELECT id FROM public.user_groups WHERE name = 'Super Group'), 'sup@test.local', 1),
                ('auth_sales', le_portal_private.erp_hash_password('SalesPass!2026'), 'Sales Person', 'salesman', (SELECT id FROM public.user_groups WHERE name = 'Sales Group'), 'sales@test.local', 1),
                ('auth_auditor', le_portal_private.erp_hash_password('AuditPass!2026'), 'Read Only Auditor', 'make_auditor', (SELECT id FROM public.user_groups WHERE name = 'Auditor Group'), 'audit@test.local', 1),
                ('auth_disabled', le_portal_private.erp_hash_password('DisPass!2026'), 'Disabled User', 'operator', (SELECT id FROM public.user_groups WHERE name = 'Sales Group'), 'dis@test.local', 0),
                ('auth_disabled_grp', le_portal_private.erp_hash_password('GrpPass!2026'), 'Disabled Group User', 'salesman', (SELECT id FROM public.user_groups WHERE name = 'Disabled Group'), 'grp@test.local', 1);
        `);
    });

    afterAll(async () => {
        if (dbClient) await dbClient.end();
        if (bootstrapClient) {
            await bootstrapClient.query(`DROP DATABASE IF EXISTS ${ISOLATED_AUTH_DB} WITH (FORCE);`);
            await bootstrapClient.end();
        }
    });

    it('authenticates superadmin, active staff, and restricted auditor identically via ERP and Portal RPCs without leaking hashes, while rejecting disabled accounts/groups', async () => {
        await dbClient.query("SET request.jwt.claim.role = 'nas_authenticated'");

        // 1. Superadmin
        const supErp = await dbClient.query(
            `SELECT public.erp_authenticate_operator('auth_super', 'SupPass!2026', 'DEV-1', 'Desktop') AS res`
        );
        const supPortal = await dbClient.query(
            `SELECT * FROM public.portal_authenticate_staff('auth_super', 'SupPass!2026')`
        );
        expect(supErp.rows[0].res.authenticated).toBe(true);
        expect(supErp.rows[0].res.user.role).toBe('superadmin');
        expect(JSON.stringify(supErp.rows[0].res)).not.toContain('password_hash');
        expect(supPortal.rows).toHaveLength(1);
        expect(supPortal.rows[0].role).toBe('superadmin');
        expect(supPortal.rows[0]).not.toHaveProperty('password_hash');

        // 2. Validate & revoke ERP session
        const tok = supErp.rows[0].res.session_token;
        const val1 = await dbClient.query(`SELECT public.erp_validate_operator_session($1) AS res`, [tok]);
        expect(val1.rows[0].res.valid).toBe(true);
        await dbClient.query(`SELECT public.erp_revoke_operator_session($1)`, [tok]);
        const val2 = await dbClient.query(`SELECT public.erp_validate_operator_session($1) AS res`, [tok]);
        expect(val2.rows[0].res.valid).toBe(false);

        // 3. Staff & Restricted Auditor
        const salesErp = await dbClient.query(
            `SELECT public.erp_authenticate_operator('auth_sales', 'SalesPass!2026', 'DEV-2', 'Desktop') AS res`
        );
        const salesPortal = await dbClient.query(
            `SELECT * FROM public.portal_authenticate_staff('auth_sales', 'SalesPass!2026')`
        );
        expect(salesErp.rows[0].res.authenticated).toBe(true);
        expect(salesErp.rows[0].res.user.role).toBe('salesman');
        expect(salesPortal.rows).toHaveLength(1);
        expect(salesPortal.rows[0].user_groups.permissions.write_quotation).toBe(true);

        const audErp = await dbClient.query(
            `SELECT public.erp_authenticate_operator('auth_auditor', 'AuditPass!2026', 'DEV-3', 'Desktop') AS res`
        );
        const audPortal = await dbClient.query(
            `SELECT * FROM public.portal_authenticate_staff('auth_auditor', 'AuditPass!2026')`
        );
        expect(audErp.rows[0].res.authenticated).toBe(true);
        expect(audErp.rows[0].res.user.role).toBe('make_auditor');
        expect(audErp.rows[0].res.user.user_groups.permissions.write_quotation).toBe(false);
        expect(audPortal.rows).toHaveLength(1);
        expect(audPortal.rows[0].user_groups.permissions.write_make).toBe(false);

        // 4. Disabled account, deactivated group member, and wrong password fail closed on BOTH RPCs
        for (const [u, p] of [
            ['auth_disabled', 'DisPass!2026'],
            ['auth_disabled_grp', 'GrpPass!2026'],
            ['auth_super', 'WrongPassword!'],
        ]) {
            const erpFail = await dbClient.query(
                `SELECT public.erp_authenticate_operator($1, $2, 'DEV-4', 'Desktop') AS res`,
                [u, p]
            );
            const portalFail = await dbClient.query(
                `SELECT * FROM public.portal_authenticate_staff($1, $2)`,
                [u, p]
            );
            expect(erpFail.rows[0].res.authenticated).toBe(false);
            expect(portalFail.rows).toHaveLength(0);
        }
    });
});
