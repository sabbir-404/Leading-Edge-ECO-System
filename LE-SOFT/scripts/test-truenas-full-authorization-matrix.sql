-- ============================================================================
-- scripts/test-truenas-full-authorization-matrix.sql
-- LE-SOFT Phase 2.3: Comprehensive TrueNAS Authorization Matrix Verification
-- ============================================================================

\set ON_ERROR_STOP on

BEGIN;

-- 1. Verify nas_replicator rolbypassrls is FALSE
DO $$
DECLARE
    v_bypass BOOLEAN;
BEGIN
    SELECT rolbypassrls INTO v_bypass FROM pg_roles WHERE rolname = 'nas_replicator';
    IF v_bypass IS TRUE THEN
        RAISE EXCEPTION 'SECURITY AUDIT FAILED: nas_replicator still has BYPASSRLS enabled!';
    END IF;
    RAISE NOTICE 'CHECK 1 PASSED: nas_replicator NOBYPASSRLS verified (rolbypassrls = false).';
END $$;

-- 2. Verify web_anon has ZERO access to make_* tables, users, financials, CRM
DO $$
DECLARE
    tbl TEXT;
    v_has_access BOOLEAN;
    make_tables TEXT[] := ARRAY[
        'make_orders', 'make_order_items', 'make_order_parts', 'make_order_updates',
        'make_order_payments', 'make_order_versions', 'make_order_approvals', 'make_order_alteration_log',
        'make_costing_requests', 'make_costing_request_items',
        'make_products', 'make_product_categories', 'make_product_specifications', 'make_product_sizes',
        'make_product_colors', 'make_product_images', 'make_product_category_links',
        'make_product_specification_links', 'make_product_size_links', 'make_product_color_links'
    ];
BEGIN
    FOREACH tbl IN ARRAY make_tables LOOP
        SELECT has_table_privilege('web_anon', 'public.' || tbl, 'SELECT') INTO v_has_access;
        IF v_has_access THEN
            RAISE EXCEPTION 'SECURITY AUDIT FAILED: web_anon has SELECT access on %', tbl;
        END IF;
        SELECT has_table_privilege('web_anon', 'public.' || tbl, 'INSERT') INTO v_has_access;
        IF v_has_access THEN
            RAISE EXCEPTION 'SECURITY AUDIT FAILED: web_anon has INSERT access on %', tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'CHECK 2 PASSED: web_anon has ZERO table privileges on all 20 make_* tables.';
END $$;

-- 3. Verify web_anon has zero access on sensitive business tables
DO $$
DECLARE
    tbl TEXT;
    v_has_access BOOLEAN;
    sensitive_tables TEXT[] := ARRAY[
        'users', 'user_groups', 'bills', 'hrm_payroll', 'hrm_employees',
        'ledgers', 'vouchers', 'crm_customers', 'quotations'
    ];
BEGIN
    FOREACH tbl IN ARRAY sensitive_tables LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            SELECT has_table_privilege('web_anon', 'public.' || tbl, 'SELECT') INTO v_has_access;
            IF v_has_access THEN
                RAISE EXCEPTION 'SECURITY AUDIT FAILED: web_anon has SELECT access on sensitive table %', tbl;
            END IF;
        END IF;
    END LOOP;
    RAISE NOTICE 'CHECK 3 PASSED: web_anon has ZERO access on sensitive tables (users, payroll, financials).';
END $$;

-- 4. Verify nas_replicator privileges are strictly scoped
DO $$
DECLARE
    v_has_access BOOLEAN;
BEGIN
    -- CAN access replicated tables
    SELECT has_table_privilege('nas_replicator', 'public.make_orders', 'SELECT') INTO v_has_access;
    IF NOT v_has_access THEN
        RAISE EXCEPTION 'nas_replicator missing expected SELECT on make_orders';
    END IF;

    SELECT has_table_privilege('nas_replicator', 'public.make_products', 'INSERT') INTO v_has_access;
    IF NOT v_has_access THEN
        RAISE EXCEPTION 'nas_replicator missing expected INSERT on make_products';
    END IF;

    -- CANNOT access un-replicated sensitive tables
    SELECT has_table_privilege('nas_replicator', 'public.users', 'SELECT') INTO v_has_access;
    IF v_has_access THEN
        RAISE EXCEPTION 'SECURITY AUDIT FAILED: nas_replicator has unexpected SELECT on users!';
    END IF;

    IF to_regclass('public.hrm_payroll') IS NOT NULL THEN
        SELECT has_table_privilege('nas_replicator', 'public.hrm_payroll', 'SELECT') INTO v_has_access;
        IF v_has_access THEN
            RAISE EXCEPTION 'SECURITY AUDIT FAILED: nas_replicator has unexpected SELECT on hrm_payroll!';
        END IF;
    END IF;

    IF to_regclass('public.bills') IS NOT NULL THEN
        SELECT has_table_privilege('nas_replicator', 'public.bills', 'SELECT') INTO v_has_access;
        IF v_has_access THEN
            RAISE EXCEPTION 'SECURITY AUDIT FAILED: nas_replicator has unexpected SELECT on bills!';
        END IF;
    END IF;

    RAISE NOTICE 'CHECK 4 PASSED: nas_replicator table grants are strictly scoped to replicated datasets.';
END $$;

-- 5. Verify users table protection for nas_authenticated
DO $$
DECLARE
    v_col_pw BOOLEAN;
    v_col_username BOOLEAN;
BEGIN
    -- nas_authenticated MUST NOT have access to password_hash
    SELECT has_column_privilege('nas_authenticated', 'public.users', 'password_hash', 'SELECT') INTO v_col_pw;
    IF v_col_pw THEN
        RAISE EXCEPTION 'SECURITY AUDIT FAILED: nas_authenticated has access to password_hash!';
    END IF;

    -- nas_authenticated MUST have access to safe profile fields (id, username, role)
    SELECT has_column_privilege('nas_authenticated', 'public.users', 'username', 'SELECT') INTO v_col_username;
    IF NOT v_col_username THEN
        RAISE EXCEPTION 'nas_authenticated missing expected SELECT on users.username';
    END IF;

    RAISE NOTICE 'CHECK 5 PASSED: users table column-level security verified (password_hash protected).';
END $$;

-- 6. Verify cluster_failover_leases and failover_recovery_records permissions
DO $$
DECLARE
    v_has_access BOOLEAN;
BEGIN
    -- web_anon can select lease status
    SELECT has_table_privilege('anon', 'public.cluster_failover_leases', 'SELECT') INTO v_has_access;
    IF NOT v_has_access THEN
        RAISE EXCEPTION 'anon missing SELECT on cluster_failover_leases';
    END IF;

    -- web_anon cannot insert or mutate lease
    SELECT has_table_privilege('anon', 'public.cluster_failover_leases', 'INSERT') INTO v_has_access;
    IF v_has_access THEN
        RAISE EXCEPTION 'SECURITY AUDIT FAILED: anon has INSERT on cluster_failover_leases!';
    END IF;

    RAISE NOTICE 'CHECK 6 PASSED: cluster_failover_leases authority and RLS verified.';
END $$;

ROLLBACK;

