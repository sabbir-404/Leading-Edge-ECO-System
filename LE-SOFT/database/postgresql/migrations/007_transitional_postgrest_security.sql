-- LE-SOFT ERP PostgreSQL 16 Migration: 007_transitional_postgrest_security.sql
-- Purpose: Forward-only, idempotent transitional security containment migration.
-- Resolves confirmed anonymous PostgREST exposure (44 tables / 15 populated / 10 UUID RPCs /
-- permissive PUBLIC RLS policies / legacy admin ALTER DEFAULT PRIVILEGES to anon),
-- preserves transitional Electron 1.9.2, WordPress portal & nas-connection-service (:8085)
-- operation under least privilege, and hardens le_erp_runtime, le_erp_readonly & le_erp_backup.
-- Preserves migrations 001-006 byte-for-byte. Zero hardcoded passwords.

BEGIN;

-- ============================================================================
-- 1. Ensure Core Least-Privilege ERP Functional Roles & Schema Boundaries
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_migrator') THEN
        CREATE ROLE le_erp_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    ELSE
        ALTER ROLE le_erp_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_runtime') THEN
        CREATE ROLE le_erp_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    ELSE
        ALTER ROLE le_erp_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_readonly') THEN
        CREATE ROLE le_erp_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    ELSE
        ALTER ROLE le_erp_readonly NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_backup') THEN
        CREATE ROLE le_erp_backup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS INHERIT;
    ELSE
        ALTER ROLE le_erp_backup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS INHERIT;
    END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS le_portal_private;

-- Harden schema CREATE & USAGE boundaries
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $$
DECLARE
    rname TEXT;
BEGIN
    FOREACH rname IN ARRAY ARRAY[
        'anon', 'web_anon', 'authenticated', 'service_role',
        'nas_authenticated', 'nas_connection_service', 'nas_replicator',
        'le_erp_runtime', 'le_erp_readonly', 'le_erp_backup'
    ] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', rname);
            EXECUTE format('REVOKE ALL ON SCHEMA le_portal_private FROM %I', rname);
        END IF;
    END LOOP;
END
$$;

REVOKE ALL ON SCHEMA le_portal_private FROM PUBLIC;
GRANT USAGE ON SCHEMA le_portal_private TO le_erp_backup;
GRANT USAGE, CREATE ON SCHEMA public TO le_erp_migrator;

GRANT USAGE ON SCHEMA public TO le_erp_runtime, le_erp_readonly, le_erp_backup;
GRANT USAGE ON SCHEMA extensions TO le_erp_migrator, le_erp_runtime;
DO $$
DECLARE
    rname TEXT;
BEGIN
    FOREACH rname IN ARRAY ARRAY['nas_authenticated', 'nas_connection_service', 'nas_replicator'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', rname);
        END IF;
    END LOOP;
END
$$;

-- Remove web_anon -> anon inheritance if present so future anon mistakes cannot leak
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_auth_members m
        JOIN pg_roles mem ON mem.oid = m.member
        JOIN pg_roles par ON par.oid = m.roleid
        WHERE mem.rolname = 'web_anon' AND par.rolname = 'anon'
    ) THEN
        REVOKE anon FROM web_anon;
    END IF;
END
$$;

-- ============================================================================
-- 2. Revoke Default Privileges & All Anonymous / Legacy Public Access
-- ============================================================================
DO $$
DECLARE
    creator_role TEXT;
    revoke_role TEXT;
    sch TEXT;
BEGIN
    FOR creator_role IN
        SELECT DISTINCT r.rolname
        FROM pg_roles r
        WHERE r.rolsuper
           OR r.rolname IN ('admin', 'postgres', 'le_erp_migrator')
           OR has_schema_privilege(r.oid, 'public', 'CREATE')
    LOOP
        BEGIN
            -- Global creator defaults MUST be revoked so PostgreSQL does not fall back to implicit PUBLIC EXECUTE on new functions
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON ROUTINES FROM PUBLIC', creator_role);
            FOREACH revoke_role IN ARRAY ARRAY['anon', 'web_anon', 'authenticated', 'service_role'] LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = revoke_role) THEN
                    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM %I', creator_role, revoke_role);
                    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM %I', creator_role, revoke_role);
                    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM %I', creator_role, revoke_role);
                    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON ROUTINES FROM %I', creator_role, revoke_role);
                END IF;
            END LOOP;

            FOREACH sch IN ARRAY ARRAY['public', 'le_portal_private'] LOOP
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON TABLES FROM PUBLIC', creator_role, sch);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM PUBLIC', creator_role, sch);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM PUBLIC', creator_role, sch);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON ROUTINES FROM PUBLIC', creator_role, sch);

                FOREACH revoke_role IN ARRAY ARRAY['anon', 'web_anon', 'authenticated', 'service_role'] LOOP
                    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = revoke_role) THEN
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON TABLES FROM %I', creator_role, sch, revoke_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM %I', creator_role, sch, revoke_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM %I', creator_role, sch, revoke_role);
                        EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I REVOKE ALL ON ROUTINES FROM %I', creator_role, sch, revoke_role);
                    END IF;
                END LOOP;
            END LOOP;
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'Skipped default privilege cleanup for creator role %', creator_role;
        END;
    END LOOP;
END
$$;

-- Clean-slate REVOKE across all tables, views, sequences, and routines in public & le_portal_private
DO $$
DECLARE
    rec RECORD;
    target_role TEXT;
    all_target_roles TEXT[] := ARRAY[
        'anon', 'web_anon', 'authenticated', 'service_role',
        'nas_authenticated', 'nas_connection_service', 'nas_replicator',
        'le_erp_runtime', 'le_erp_readonly', 'le_erp_backup'
    ];
BEGIN
    -- Tables, partitioned tables, views, materialized views
    FOR rec IN
        SELECT n.nspname AS schema_name, c.relname AS rel_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'le_portal_private')
          AND c.relkind IN ('r', 'p', 'v', 'm')
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.rel_name);
        FOREACH target_role IN ARRAY all_target_roles LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target_role) THEN
                EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.rel_name, target_role);
            END IF;
        END LOOP;
    END LOOP;

    -- Sequences
    FOR rec IN
        SELECT schemaname, sequencename
        FROM pg_sequences
        WHERE schemaname IN ('public', 'le_portal_private')
    LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM PUBLIC', rec.schemaname, rec.sequencename);
        FOREACH target_role IN ARRAY all_target_roles LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target_role) THEN
                EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM %I', rec.schemaname, rec.sequencename, target_role);
            END IF;
        END LOOP;
    END LOOP;

    -- Functions / procedures (exact signature revoke closes uuid-ossp & public RPC surface)
    FOR rec IN
        SELECT n.nspname AS schema_name,
               p.proname AS func_name,
               pg_get_function_identity_arguments(p.oid) AS func_args
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('public', 'le_portal_private', 'extensions')
    LOOP
        EXECUTE format('REVOKE ALL ON ROUTINE %I.%I(%s) FROM PUBLIC', rec.schema_name, rec.func_name, rec.func_args);
        FOREACH target_role IN ARRAY all_target_roles LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = target_role) THEN
                EXECUTE format('REVOKE ALL ON ROUTINE %I.%I(%s) FROM %I', rec.schema_name, rec.func_name, rec.func_args, target_role);
            END IF;
        END LOOP;
    END LOOP;
END
$$;

-- ============================================================================
-- 3. Transitional Authenticated PostgREST Role: nas_authenticated
--    Explicit per-table/per-method/per-column least privilege (NO auth_tables blanket)
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
    col_list TEXT := '';
    c_name TEXT;
    nas_select_only TEXT[] := ARRAY[
        'user_groups',
        'permission_levels'
    ];
    nas_append_only TEXT[] := ARRAY[
        'bill_audit',
        'system_audit_log',
        'field_audit_logs',
        'document_chatter_logs',
        'system_emails',
        'client_error_reports',
        'market_analysis_history',
        'product_price_history'
    ];
    nas_no_delete TEXT[] := ARRAY[
        'companies',
        'billing_customers',
        'bill_payments',
        'bill_shipping',
        'shipping_status_log',
        'crm_customers',
        'crm_tracking',
        'bom',
        'bom_items',
        'product_documents',
        'product_relationships',
        'product_variants',
        'gl_entries',
        'stock_ledger_entries',
        'inventory_transactions',
        'journal_entries',
        'journal_items',
        'hrm_attendance',
        'hrm_leaves',
        'hrm_payroll',
        'internal_messages',
        'device_sessions',
        'exchange_items',
        'branches',
        'financial_periods',
        'payment_allocations',
        'quotation_revisions',
        'damaged_goods'
    ];
    nas_full_crud TEXT[] := ARRAY[
        'make_orders',
        'make_order_items',
        'make_order_updates',
        'make_order_payments',
        'make_order_versions',
        'make_order_approvals',
        'make_order_alteration_log',
        'make_order_parts',
        'make_costing_requests',
        'make_costing_request_items',
        'make_products',
        'make_product_categories',
        'make_product_category_links',
        'make_product_colors',
        'make_product_color_links',
        'make_product_sizes',
        'make_product_size_links',
        'make_product_specifications',
        'make_product_specification_links',
        'make_product_images',
        'products',
        'product_origins',
        'product_model_rules',
        'product_attributes',
        'product_attribute_values',
        'product_competitor_urls',
        'units',
        'godowns',
        'stock_groups',
        'stock_items',
        'payment_methods',
        'quotations',
        'quotation_items',
        'voucher_types',
        'groups',
        'ledgers',
        'vouchers',
        'voucher_entries',
        'bills',
        'bill_items',
        'purchase_bills',
        'purchase_bill_items',
        'purchase_requisitions',
        'purchase_requisition_items',
        'purchase_requisition_approvals',
        'purchase_requisition_status_history',
        'purchase_requisition_quotes',
        'supplier_settlements',
        'customer_addresses',
        'customer_payments',
        'exchange_orders',
        'hrm_employees',
        'hrm_holidays',
        'notifications'
    ];
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        FOREACH tbl IN ARRAY nas_select_only LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT ON TABLE public.%I TO nas_authenticated', tbl);
            END IF;
        END LOOP;

        FOREACH tbl IN ARRAY nas_append_only LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO nas_authenticated', tbl);
            END IF;
        END LOOP;

        FOREACH tbl IN ARRAY nas_no_delete LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO nas_authenticated', tbl);
            END IF;
        END LOOP;

        FOREACH tbl IN ARRAY nas_full_crud LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nas_authenticated', tbl);
            END IF;
        END LOOP;

        -- Column-level staff directory access: STRICTLY excludes password_hash and auth_id
        IF to_regclass('public.users') IS NOT NULL THEN
            FOREACH c_name IN ARRAY ARRAY['id', 'username', 'full_name', 'role', 'group_id', 'email', 'phone', 'is_active', 'created_at'] LOOP
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = c_name
                ) THEN
                    col_list := col_list || CASE WHEN col_list = '' THEN '' ELSE ', ' END || quote_ident(c_name);
                END IF;
            END LOOP;
            IF col_list <> '' THEN
                EXECUTE format('GRANT SELECT (%s) ON TABLE public.users TO nas_authenticated', col_list);
            END IF;
        END IF;

        -- Explicit PostgREST RPC allowlist for authenticated WordPress SSO bridge ONLY
        IF to_regprocedure('public.portal_authenticate_staff(text,text,text,text)') IS NOT NULL THEN
            GRANT EXECUTE ON FUNCTION public.portal_authenticate_staff(text, text, text, text) TO nas_authenticated;
        END IF;
    END IF;
END
$$;

-- Sequences owned by tables where nas_authenticated holds INSERT (strictly excludes nas_client_registry & erp_*)
DO $$
DECLARE
    seq_rec RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        FOR seq_rec IN
            SELECT DISTINCT ns.nspname AS seq_schema, s.relname AS seq_name, t.relname AS tbl_name
            FROM pg_class s
            JOIN pg_namespace ns ON ns.oid = s.relnamespace
            JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
            JOIN pg_class t ON t.oid = d.refobjid
            JOIN pg_namespace nt ON nt.oid = t.relnamespace
            WHERE s.relkind = 'S'
              AND ns.nspname = 'public'
              AND nt.nspname = 'public'
              AND has_table_privilege('nas_authenticated', format('%I.%I', nt.nspname, t.relname), 'INSERT')
        LOOP
            EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %I.%I TO nas_authenticated', seq_rec.seq_schema, seq_rec.seq_name);
        END LOOP;
    END IF;
END
$$;

-- ============================================================================
-- 4. Dedicated Infrastructure Roles: nas_connection_service & nas_replicator
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
    seq_rec RECORD;
    rep_tables TEXT[] := ARRAY[
        'make_orders', 'make_order_items', 'make_order_updates',
        'make_products', 'make_product_categories', 'make_product_colors',
        'make_product_sizes', 'make_product_specifications',
        'nas_replicated_files', 'nas_replication_checkpoints', 'nas_replication_id_map'
    ];
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_connection_service') THEN
        IF to_regclass('public.nas_client_registry') IS NOT NULL THEN
            GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nas_client_registry TO nas_connection_service;
            FOR seq_rec IN
                SELECT ns.nspname AS seq_schema, s.relname AS seq_name
                FROM pg_class s
                JOIN pg_namespace ns ON ns.oid = s.relnamespace
                JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
                JOIN pg_class t ON t.oid = d.refobjid
                JOIN pg_namespace nt ON nt.oid = t.relnamespace
                WHERE s.relkind = 'S' AND nt.nspname = 'public' AND t.relname = 'nas_client_registry'
            LOOP
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO nas_connection_service', seq_rec.seq_schema, seq_rec.seq_name);
            END LOOP;
        END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_replicator') THEN
        FOREACH tbl IN ARRAY rep_tables LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nas_replicator', tbl);
            END IF;
        END LOOP;
        FOR seq_rec IN
            SELECT DISTINCT ns.nspname AS seq_schema, s.relname AS seq_name
            FROM pg_class s
            JOIN pg_namespace ns ON ns.oid = s.relnamespace
            JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
            JOIN pg_class t ON t.oid = d.refobjid
            JOIN pg_namespace nt ON nt.oid = t.relnamespace
            WHERE s.relkind = 'S' AND ns.nspname = 'public' AND nt.nspname = 'public'
              AND has_table_privilege('nas_replicator', format('%I.%I', nt.nspname, t.relname), 'INSERT')
        LOOP
            EXECUTE format('GRANT USAGE, SELECT, UPDATE ON SEQUENCE %I.%I TO nas_replicator', seq_rec.seq_schema, seq_rec.seq_name);
        END LOOP;
    END IF;
END
$$;

-- ============================================================================
-- 5. Hardened PHP API Runtime Role: le_erp_runtime (Explicit Only)
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
    seq_rec RECORD;
    rt_select_insert_update TEXT[] := ARRAY[
        'users', 'user_groups', 'permission_levels', 'companies', 'branches', 'financial_periods',
        'godowns', 'units', 'groups', 'ledgers', 'payment_methods', 'voucher_types', 'vouchers',
        'voucher_entries', 'gl_entries', 'journal_entries', 'journal_items',
        'billing_customers', 'customer_addresses', 'customer_payments', 'crm_customers', 'crm_tracking',
        'bills', 'bill_items', 'bill_payments', 'bill_shipping', 'bill_audit', 'shipping_status_log',
        'exchange_orders', 'exchange_items', 'payment_allocations',
        'purchase_bills', 'purchase_bill_items', 'supplier_settlements',
        'purchase_requisitions', 'purchase_requisition_items', 'purchase_requisition_approvals',
        'purchase_requisition_quotes', 'purchase_requisition_status_history',
        'products', 'product_origins', 'product_model_rules', 'product_documents',
        'product_relationships', 'product_variants', 'product_attributes', 'product_attribute_values',
        'product_competitor_urls', 'market_analysis_history', 'product_price_history',
        'bom', 'bom_items', 'stock_groups', 'stock_items', 'stock_ledger_entries',
        'inventory_transactions', 'damaged_goods',
        'quotations', 'quotation_items', 'quotation_revisions',
        'make_orders', 'make_order_items', 'make_order_payments', 'make_order_updates',
        'make_order_versions', 'make_order_approvals', 'make_order_alteration_log', 'make_order_parts',
        'make_costing_requests', 'make_costing_request_items',
        'make_products', 'make_product_categories', 'make_product_category_links',
        'make_product_colors', 'make_product_color_links', 'make_product_sizes',
        'make_product_size_links', 'make_product_specifications', 'make_product_specification_links',
        'make_product_images',
        'notifications', 'internal_messages', 'system_emails', 'document_chatter_logs',
        'system_audit_log', 'field_audit_logs', 'device_sessions', 'client_error_reports',
        'hrm_employees', 'hrm_attendance', 'hrm_leaves', 'hrm_holidays', 'hrm_payroll',
        'erp_auth_throttle', 'erp_refresh_tokens', 'erp_document_sequences', 'erp_api_idempotency',
        'erp_reconciliation_exceptions', 'sync_events', 'client_sync_states', 'sync_conflict_logs'
    ];
    rt_approved_delete TEXT[] := ARRAY[
        'erp_refresh_tokens',
        'erp_auth_throttle',
        'erp_api_idempotency',
        'device_sessions',
        'make_order_items',
        'quotation_items',
        'product_attribute_values',
        'product_competitor_urls',
        'make_product_category_links',
        'make_product_size_links',
        'make_product_color_links',
        'make_product_specification_links'
    ];
BEGIN
    FOREACH tbl IN ARRAY rt_select_insert_update LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO le_erp_runtime', tbl);
        END IF;
    END LOOP;

    IF to_regclass('public.erp_schema_migrations') IS NOT NULL THEN
        GRANT SELECT ON TABLE public.erp_schema_migrations TO le_erp_runtime;
    END IF;
    IF to_regclass('public.erp_source_identity_map') IS NOT NULL THEN
        GRANT SELECT ON TABLE public.erp_source_identity_map TO le_erp_runtime;
    END IF;

    FOREACH tbl IN ARRAY rt_approved_delete LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('GRANT DELETE ON TABLE public.%I TO le_erp_runtime', tbl);
        END IF;
    END LOOP;

    FOR seq_rec IN
        SELECT DISTINCT ns.nspname AS seq_schema, s.relname AS seq_name
        FROM pg_class s
        JOIN pg_namespace ns ON ns.oid = s.relnamespace
        JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
        JOIN pg_class t ON t.oid = d.refobjid
        JOIN pg_namespace nt ON nt.oid = t.relnamespace
        WHERE s.relkind = 'S' AND ns.nspname = 'public' AND nt.nspname = 'public'
          AND has_table_privilege('le_erp_runtime', format('%I.%I', nt.nspname, t.relname), 'INSERT')
    LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO le_erp_runtime', seq_rec.seq_schema, seq_rec.seq_name);
    END LOOP;

    -- Explicit function allowlist ONLY (NO blanket EXECUTE ON ALL FUNCTIONS; zero trigger RPCs)
    IF to_regprocedure('public.fn_allocate_document_sequence(text,text,integer,text,integer,bigint)') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION public.fn_allocate_document_sequence(text, text, integer, text, integer, bigint) TO le_erp_runtime;
    END IF;
    IF to_regprocedure('public.fn_claim_or_replay_idempotency(text,text,text,text,integer,text,integer,boolean)') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION public.fn_claim_or_replay_idempotency(text, text, text, text, integer, text, integer, boolean) TO le_erp_runtime;
    END IF;
END
$$;

-- ============================================================================
-- 6. Hardened Readonly Role: le_erp_readonly
--    Excludes ALL secret-bearing/auth/session/system tables and users.password_hash/auth_id
-- ============================================================================
DO $$
DECLARE
    rec RECORD;
    seq_rec RECORD;
    ro_col_list TEXT := '';
    c_name TEXT;
    ro_excluded TEXT[] := ARRAY[
        'users',
        'erp_refresh_tokens',
        'erp_auth_throttle',
        'erp_api_idempotency',
        'erp_source_identity_map',
        'erp_schema_migrations',
        'device_sessions',
        'app_license',
        'system_emails',
        'internal_messages',
        'client_error_reports',
        'nas_client_registry',
        'nas_replicated_files',
        'nas_replication_checkpoints',
        'nas_replication_id_map',
        'recovery_batch_ledger',
        'recovery_batch_records',
        'cluster_failover_leases',
        'hrm_payroll'
    ];
BEGIN
    FOR rec IN
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'public'
          AND NOT (tablename = ANY(ro_excluded))
    LOOP
        EXECUTE format('GRANT SELECT ON TABLE public.%I TO le_erp_readonly', rec.tablename);
    END LOOP;

    -- Safe non-secret staff profile columns ONLY (excludes password_hash, auth_id, email, phone, lockout fields)
    IF to_regclass('public.users') IS NOT NULL THEN
        FOREACH c_name IN ARRAY ARRAY['id', 'username', 'full_name', 'role', 'group_id', 'branch_id', 'is_active', 'created_at', 'updated_at'] LOOP
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'users' AND column_name = c_name
            ) THEN
                ro_col_list := ro_col_list || CASE WHEN ro_col_list = '' THEN '' ELSE ', ' END || quote_ident(c_name);
            END IF;
        END LOOP;
        IF ro_col_list <> '' THEN
            EXECUTE format('GRANT SELECT (%s) ON TABLE public.users TO le_erp_readonly', ro_col_list);
        END IF;
    END IF;

    -- Read sequence metadata strictly for tables where le_erp_readonly can SELECT
    FOR seq_rec IN
        SELECT DISTINCT ns.nspname AS seq_schema, s.relname AS seq_name
        FROM pg_class s
        JOIN pg_namespace ns ON ns.oid = s.relnamespace
        JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
        JOIN pg_class t ON t.oid = d.refobjid
        JOIN pg_namespace nt ON nt.oid = t.relnamespace
        WHERE s.relkind = 'S' AND ns.nspname = 'public' AND nt.nspname = 'public'
          AND has_table_privilege('le_erp_readonly', format('%I.%I', nt.nspname, t.relname), 'SELECT')
    LOOP
        EXECUTE format('GRANT SELECT ON SEQUENCE %I.%I TO le_erp_readonly', seq_rec.seq_schema, seq_rec.seq_name);
    END LOOP;
END
$$;

-- ============================================================================
-- 7. Dedicated Backup Role: le_erp_backup (Elevated BYPASSRLS for dumps ONLY)
-- ============================================================================
GRANT pg_read_all_data TO le_erp_backup;
DO $$
DECLARE
    rec RECORD;
    seq_rec RECORD;
BEGIN
    FOR rec IN
        SELECT schemaname, tablename
        FROM pg_tables
        WHERE schemaname IN ('public', 'le_portal_private')
    LOOP
        EXECUTE format('GRANT SELECT ON TABLE %I.%I TO le_erp_backup', rec.schemaname, rec.tablename);
    END LOOP;

    FOR seq_rec IN
        SELECT schemaname, sequencename
        FROM pg_sequences
        WHERE schemaname IN ('public', 'le_portal_private')
    LOOP
        EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO le_erp_backup', seq_rec.schemaname, seq_rec.sequencename);
    END LOOP;
END
$$;

-- ============================================================================
-- 8. Row-Level Security (RLS) Cleanup & Explicit Target Coverage
-- ============================================================================
DO $$
DECLARE
    pol_rec RECORD;
    cls_rec RECORD;
BEGIN
    -- 8a. Remove permissive PUBLIC policies on voucher_types & make_product_categories
    IF to_regclass('public.voucher_types') IS NOT NULL AND EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='voucher_types' AND c.relrowsecurity
    ) THEN
        FOR pol_rec IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'voucher_types'
              AND ('public' = ANY(roles) OR policyname LIKE 'Allow public%' OR policyname = 'erp_roles_select_policy')
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.voucher_types', pol_rec.policyname);
        END LOOP;

        DROP POLICY IF EXISTS voucher_types_nas_auth_rw ON public.voucher_types;
        CREATE POLICY voucher_types_nas_auth_rw ON public.voucher_types
            FOR ALL TO nas_authenticated
            USING (pg_has_role(current_user, 'nas_authenticated', 'USAGE'))
            WITH CHECK (pg_has_role(current_user, 'nas_authenticated', 'USAGE'));

        DROP POLICY IF EXISTS voucher_types_erp_runtime_rw ON public.voucher_types;
        CREATE POLICY voucher_types_erp_runtime_rw ON public.voucher_types
            FOR ALL TO le_erp_runtime
            USING (pg_has_role(current_user, 'le_erp_runtime', 'USAGE'))
            WITH CHECK (pg_has_role(current_user, 'le_erp_runtime', 'USAGE'));

        DROP POLICY IF EXISTS voucher_types_readonly_select ON public.voucher_types;
        CREATE POLICY voucher_types_readonly_select ON public.voucher_types
            FOR SELECT TO le_erp_readonly
            USING (pg_has_role(current_user, 'le_erp_readonly', 'USAGE'));

        DROP POLICY IF EXISTS voucher_types_backup_select ON public.voucher_types;
        CREATE POLICY voucher_types_backup_select ON public.voucher_types
            FOR SELECT TO le_erp_backup
            USING (pg_has_role(current_user, 'le_erp_backup', 'USAGE'));
    END IF;

    IF to_regclass('public.make_product_categories') IS NOT NULL AND EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='make_product_categories' AND c.relrowsecurity
    ) THEN
        FOR pol_rec IN
            SELECT policyname FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'make_product_categories'
              AND ('public' = ANY(roles) OR policyname = 'Allow all access to make_product_categories' OR policyname = 'erp_roles_select_policy')
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.make_product_categories', pol_rec.policyname);
        END LOOP;

        DROP POLICY IF EXISTS make_product_categories_nas_auth_rw ON public.make_product_categories;
        CREATE POLICY make_product_categories_nas_auth_rw ON public.make_product_categories
            FOR ALL TO nas_authenticated
            USING (pg_has_role(current_user, 'nas_authenticated', 'USAGE'))
            WITH CHECK (pg_has_role(current_user, 'nas_authenticated', 'USAGE'));

        DROP POLICY IF EXISTS make_product_categories_erp_runtime_rw ON public.make_product_categories;
        CREATE POLICY make_product_categories_erp_runtime_rw ON public.make_product_categories
            FOR ALL TO le_erp_runtime
            USING (pg_has_role(current_user, 'le_erp_runtime', 'USAGE'))
            WITH CHECK (pg_has_role(current_user, 'le_erp_runtime', 'USAGE'));

        DROP POLICY IF EXISTS make_product_categories_readonly_select ON public.make_product_categories;
        CREATE POLICY make_product_categories_readonly_select ON public.make_product_categories
            FOR SELECT TO le_erp_readonly
            USING (pg_has_role(current_user, 'le_erp_readonly', 'USAGE'));

        DROP POLICY IF EXISTS make_product_categories_replicator_rw ON public.make_product_categories;
        CREATE POLICY make_product_categories_replicator_rw ON public.make_product_categories
            FOR ALL TO nas_replicator
            USING (pg_has_role(current_user, 'nas_replicator', 'USAGE'))
            WITH CHECK (pg_has_role(current_user, 'nas_replicator', 'USAGE'));

        DROP POLICY IF EXISTS make_product_categories_backup_select ON public.make_product_categories;
        CREATE POLICY make_product_categories_backup_select ON public.make_product_categories
            FOR SELECT TO le_erp_backup
            USING (pg_has_role(current_user, 'le_erp_backup', 'USAGE'));
    END IF;

    -- 8b. Keep nas_client_registry strictly limited (no nas_authenticated / anon / readonly)
    IF to_regclass('public.nas_client_registry') IS NOT NULL AND EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname='nas_client_registry' AND c.relrowsecurity
    ) THEN
        DROP POLICY IF EXISTS erp_roles_select_policy ON public.nas_client_registry;
        DROP POLICY IF EXISTS nas_client_registry_backup_select ON public.nas_client_registry;
        CREATE POLICY nas_client_registry_backup_select ON public.nas_client_registry
            FOR SELECT TO le_erp_backup
            USING (pg_has_role(current_user, 'le_erp_backup', 'USAGE'));
    END IF;

    -- 8c. Dynamic safeguard: cover ANY other public RLS-enabled business table cleanly for le_erp_runtime
    -- (excluding infrastructure-only nas_client_registry and nas_replication_*)
    FOR cls_rec IN
        SELECT c.relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p')
          AND c.relrowsecurity IS TRUE
          AND c.relname NOT IN (
              'voucher_types', 'make_product_categories',
              'nas_client_registry', 'nas_replication_checkpoints',
              'nas_replication_id_map', 'nas_replicated_files'
          )
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies p
            WHERE p.schemaname = 'public' AND p.tablename = cls_rec.relname
              AND 'le_erp_runtime' = ANY(p.roles)
        ) THEN
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL TO le_erp_runtime USING (pg_has_role(current_user, ''le_erp_runtime'', ''USAGE'')) WITH CHECK (pg_has_role(current_user, ''le_erp_runtime'', ''USAGE''))',
                cls_rec.relname || '_erp_runtime_rw',
                cls_rec.relname
            );
            RAISE NOTICE 'Added missing le_erp_runtime RLS policy on public.%', cls_rec.relname;
        END IF;
    END LOOP;
END
$$;

-- Notify PostgREST to reload schema and role/ACL caches immediately upon commit
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

COMMIT;
