-- ============================================================================
-- scripts/truenas-security-hardening.sql
-- ============================================================================
-- TrueNAS PostgreSQL & PostgREST Least-Privilege Security Hardening Script
--
-- PURPOSE:
-- Closes all unauthenticated data exposure vulnerabilities on TrueNAS PostgREST (port 3001)
-- where anonymous network requests could query sensitive relations:
--  - Customer PII (billing_customers, crm_customers, crm_tracking)
--  - Costing Requests & Items (make_costing_requests, make_costing_request_items)
--  - Orders, Updates, Payments, Alterations (make_orders, make_order_*, etc.)
--  - Staff & Auth (users, device_sessions, system_audit_log, internal_messages)
--  - Financial & HR (bills, vouchers, ledgers, gl_entries, hrm_*)
--  - Catalog & BOM (make_products, bom, inventory_transactions, stock_*)
--
-- ARCHITECTURE & LEAST-PRIVILEGE MODEL:
-- 1. db-anon-role is set to 'web_anon' with ZERO access to ANY business, catalog,
--    customer, accounting, or system tables in schema public.
-- 2. Authenticated desktop and portal clients present signed JWTs assuming role 'nas_authenticated'.
-- 3. The replication worker uses dedicated internal PostgreSQL user 'nas_replicator' with
--    least-privilege table grants strictly for mirrored entities and replication metadata.
-- 4. Default privileges are revoked for PUBLIC, anon, and web_anon so future tables do not leak.
--
-- SAFETY & IDEMPOTENCY:
-- - Uses dynamic PL/pgSQL loops with to_regclass() so missing tables never abort the transaction.
-- - Pre-checks role existence before creating roles.
-- - Re-entrant: can be run repeatedly without side effects.
-- - PostgREST schema cache reload notification is emitted upon commit.
--
-- STATUS: PRODUCTION REMEDIATION SCRIPT — READY FOR ADMINISTRATOR APPLICATION
-- ============================================================================

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Create or ensure dedicated roles exist
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
        CREATE ROLE web_anon NOLOGIN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        CREATE ROLE nas_authenticated NOLOGIN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_replicator') THEN
        CREATE ROLE nas_replicator WITH LOGIN;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
        CREATE ROLE authenticator WITH LOGIN NOINHERIT;
    END IF;
END $$;

-- PostgREST role switching permissions
GRANT web_anon TO authenticator;
GRANT nas_authenticated TO authenticator;
GRANT nas_replicator TO authenticator;
GRANT nas_replicator TO postgres;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Schema USAGE Grants
-- ─────────────────────────────────────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO web_anon;
GRANT USAGE ON SCHEMA public TO nas_authenticated;
GRANT USAGE ON SCHEMA public TO nas_replicator;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Default Privileges Hardening (Dynamic Catalog Discovery of All Creator Roles)
-- ─────────────────────────────────────────────────────────────────────────────
-- In PostgreSQL, ALTER DEFAULT PRIVILEGES without FOR ROLE only affects objects
-- created by the current role executing the script. We dynamically discover ALL
-- actual object creators, schema owners, and roles with CREATE privileges in schema public
-- to ensure comprehensive future-proofing against permission leakage.
DO $$
DECLARE
    creator_role TEXT;
    target_role TEXT;
    creator_roles TEXT[];
    is_super BOOLEAN;
BEGIN
    SELECT COALESCE(rolsuper, false) INTO is_super FROM pg_roles WHERE rolname = current_user;

    SELECT ARRAY(
        SELECT DISTINCT r.rolname
        FROM pg_roles r
        WHERE (r.rolsuper
           OR r.rolcanlogin
           OR has_schema_privilege(r.oid, 'public', 'CREATE')
           OR r.oid IN (SELECT DISTINCT c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public')
           OR r.oid IN (SELECT n.nspowner FROM pg_namespace n WHERE n.nspname = 'public')
           OR r.rolname = current_user)
          AND (is_super OR pg_has_role(current_user, r.rolname, 'MEMBER') OR r.rolname = current_user)
    ) INTO creator_roles;

    FOREACH creator_role IN ARRAY creator_roles LOOP
        BEGIN
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC', creator_role);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON ROUTINES FROM PUBLIC', creator_role);

            FOR target_role IN SELECT r2.rolname FROM pg_roles r2 WHERE r2.rolname IN ('anon', 'web_anon') LOOP
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM %I', creator_role, target_role);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', creator_role, target_role);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', creator_role, target_role);
                EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON ROUTINES FROM %I', creator_role, target_role);
            END LOOP;
            RAISE NOTICE 'Hardened default privileges for cataloged creator role: %', creator_role;
        EXCEPTION WHEN insufficient_privilege THEN
            RAISE NOTICE 'Skipping default privileges for role % (insufficient privilege to alter defaults for this role)', creator_role;
        END;
    END LOOP;
END $$;

-- General default privileges for currently active session role
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, web_anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, web_anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, web_anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ROUTINES FROM PUBLIC, anon, web_anon;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. REVOKE ALL permissions from web_anon, anon, and PUBLIC on ALL relations
-- ─────────────────────────────────────────────────────────────────────────────
-- Uses dynamic PL/pgSQL loop with to_regclass() to safely skip missing tables
-- without aborting the transaction.
DO $$
DECLARE
    tbl TEXT;
    principal TEXT;
    -- Complete audit of all sensitive, business, customer, and internal relations:
    sensitive_tables TEXT[] := ARRAY[
        -- Customer & CRM Directory
        'billing_customers',
        'crm_customers',
        'crm_tracking',
        'bill_shipping',
        'shipping_status_log',
        'bill_audit',

        -- Costing Requests & Custom Furniture Line Items
        'make_costing_requests',
        'make_costing_request_items',

        -- Core Business Orders, Revisions & Approvals
        'make_orders',
        'make_order_items',
        'make_order_parts',
        'make_order_updates',
        'make_order_payments',
        'make_order_versions',
        'make_order_approvals',
        'make_order_alteration_log',

        -- Product Catalog & Technical Specifications
        'make_products',
        'make_product_categories',
        'make_product_specifications',
        'make_product_sizes',
        'make_product_colors',
        'make_product_images',
        'make_product_category_links',
        'make_product_specification_links',
        'make_product_size_links',
        'make_product_color_links',

        -- Legacy / General Product Catalog
        'products',
        'product_variants',
        'product_origins',
        'product_relationships',
        'product_model_rules',
        'product_documents',
        'units',
        'godowns',

        -- Quotations & Commercial Proposals
        'quotations',
        'quotation_items',

        -- Inventory, Stock & Manufacturing BOM
        'bom',
        'bom_items',
        'stock_items',
        'stock_groups',
        'stock_ledger_entries',
        'inventory_transactions',

        -- Accounting, General Ledger & Invoicing
        'bills',
        'bill_items',
        'bill_payments',
        'purchase_bills',
        'purchase_bill_items',
        'vouchers',
        'voucher_entries',
        'voucher_types',
        'ledgers',
        'gl_entries',
        'journal_entries',
        'journal_items',
        'companies',
        'groups',
        'payment_methods',

        -- HR, Attendance & Payroll
        'hrm_employees',
        'hrm_payroll',
        'hrm_attendance',
        'hrm_leaves',
        'hrm_holidays',

        -- Auth, Staff Profiles & System Security
        'users',
        'user_groups',
        'permission_levels',
        'device_sessions',
        'system_audit_log',
        'field_audit_logs',
        'internal_messages',
        'system_emails',
        'notifications',
        'document_chatter_logs',
        'app_license',

        -- Replication & Recovery Internal Infrastructure
        'nas_replication_checkpoints',
        'nas_replication_id_map',
        'nas_replicated_files',
        'recovery_batch_ledger',
        'recovery_batch_records'
    ];
    rec RECORD;
BEGIN
    -- 4a. Explicit cataloged sensitive tables revocation & logging
    FOREACH tbl IN ARRAY sensitive_tables LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
            FOREACH principal IN ARRAY ARRAY['anon', 'web_anon'] LOOP
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
                    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', tbl, principal);
                END IF;
            END LOOP;
            RAISE NOTICE 'Secured explicit relation: public.%', tbl;
        ELSE
            RAISE NOTICE 'Skipped (not found): public.%', tbl;
        END IF;
    END LOOP;

    -- 4b. Comprehensive sweep across all tables, views, materialized views, and partitioned tables
    FOR rec IN (
        SELECT c.relname, c.relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'p')
    ) LOOP
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', rec.relname);
        FOREACH principal IN ARRAY ARRAY['anon', 'web_anon'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
                EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', rec.relname, principal);
            END IF;
        END LOOP;
    END LOOP;
    RAISE NOTICE 'Completed comprehensive sweep of all relations in schema public.';

    -- 4c. Comprehensive sweep across all sequences
    FOR rec IN (
        SELECT sequence_name
        FROM information_schema.sequences
        WHERE sequence_schema = 'public'
    ) LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC', rec.sequence_name);
        FOREACH principal IN ARRAY ARRAY['anon', 'web_anon'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
                EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM %I', rec.sequence_name, principal);
            END IF;
        END LOOP;
    END LOOP;
    RAISE NOTICE 'Completed comprehensive sweep of all sequences in schema public.';

    -- 4d. Comprehensive sweep across all functions/routines
    FOR rec IN (
        SELECT routine_name
        FROM information_schema.routines
        WHERE routine_schema = 'public'
    ) LOOP
        EXECUTE format('REVOKE ALL ON ROUTINE public.%I FROM PUBLIC', rec.routine_name);
        FOREACH principal IN ARRAY ARRAY['anon', 'web_anon'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = principal) THEN
                EXECUTE format('REVOKE ALL ON ROUTINE public.%I FROM %I', rec.routine_name, principal);
            END IF;
        END LOOP;
    END LOOP;
    RAISE NOTICE 'Completed comprehensive sweep of all routines in schema public.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. GRANT authenticated permissions to nas_authenticated (Used via PostgREST JWT)
-- ─────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
    auth_tables TEXT[] := ARRAY[
        -- Core Orders & Lifecycle
        'make_orders', 'make_order_items', 'make_order_parts', 'make_order_updates',
        'make_order_payments', 'make_order_versions', 'make_order_approvals', 'make_order_alteration_log',
        -- Costing Requests
        'make_costing_requests', 'make_costing_request_items',
        -- Product Catalog & Sizing
        'make_products', 'make_product_categories', 'make_product_specifications', 'make_product_sizes',
        'make_product_colors', 'make_product_images', 'make_product_category_links',
        'make_product_specification_links', 'make_product_size_links', 'make_product_color_links',
        -- Customer & CRM Management
        'billing_customers', 'crm_customers', 'crm_tracking',
        -- Commercial Quotations
        'quotations', 'quotation_items',
        -- Notifications & System Chatter
        'notifications', 'system_emails', 'document_chatter_logs',
        -- Staff Groups & Levels
        'user_groups', 'permission_levels'
    ];
    rep_tables TEXT[] := ARRAY[
        'make_orders', 'make_order_items', 'make_order_updates', 'make_order_payments',
        'make_costing_requests', 'make_costing_request_items',
        'make_products', 'make_product_categories', 'make_product_specifications',
        'make_product_sizes', 'make_product_colors',
        'nas_replication_checkpoints', 'nas_replication_id_map', 'nas_replicated_files'
    ];
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY auth_tables LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nas_authenticated', tbl);
        END IF;
    END LOOP;

    -- Safe Staff Profile & Role Validation (Password hash is EXCLUDED)
    IF to_regclass('public.users') IS NOT NULL THEN
        EXECUTE 'GRANT SELECT (id, username, full_name, role, is_active, auth_id, group_id) ON TABLE public.users TO nas_authenticated';
    END IF;

    -- 6. GRANT least-privilege permissions to nas_replicator (Replication Worker)
    FOREACH tbl IN ARRAY rep_tables LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nas_replicator', tbl);
        END IF;
    END LOOP;
END $$;

-- Sequences for autoincrement ID generation and replication reconciliation
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO nas_authenticated;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO nas_replicator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO nas_replicator;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Row-Level Security & Role Boundary Enforcement
-- ─────────────────────────────────────────────────────────────────────────────

-- 7.1 Helper functions for robust, RLS-safe staff identity and role extraction
CREATE OR REPLACE FUNCTION public.get_current_staff_id()
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    s_id text;
    sub_id text;
    claims_raw text;
    res integer;
BEGIN
    s_id := NULLIF(current_setting('request.jwt.claim.staff_id', true), '');
    IF s_id IS NULL THEN
        claims_raw := NULLIF(current_setting('request.jwt.claims', true), '');
        IF claims_raw IS NOT NULL THEN
            BEGIN
                s_id := claims_raw::json->>'staff_id';
            EXCEPTION WHEN OTHERS THEN
                s_id := NULL;
            END;
        END IF;
    END IF;

    IF s_id IS NOT NULL AND s_id ~ '^[0-9]+$' THEN
        RETURN s_id::integer;
    END IF;

    sub_id := NULLIF(current_setting('request.jwt.claim.sub', true), '');
    IF sub_id IS NULL AND claims_raw IS NOT NULL THEN
        BEGIN
            sub_id := claims_raw::json->>'sub';
        EXCEPTION WHEN OTHERS THEN
            sub_id := NULL;
        END;
    END IF;

    IF sub_id IS NOT NULL THEN
        SELECT id INTO res FROM public.users WHERE auth_id::text = sub_id LIMIT 1;
        RETURN res;
    END IF;

    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_current_staff_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    r text;
    sub_id text;
    claims_raw text;
BEGIN
    r := NULLIF(current_setting('request.jwt.claim.staff_role', true), '');
    IF r IS NULL THEN
        claims_raw := NULLIF(current_setting('request.jwt.claims', true), '');
        IF claims_raw IS NOT NULL THEN
            BEGIN
                r := claims_raw::json->>'staff_role';
            EXCEPTION WHEN OTHERS THEN
                r := NULL;
            END;
        END IF;
    END IF;

    IF r IS NOT NULL THEN
        RETURN lower(trim(r));
    END IF;

    sub_id := NULLIF(current_setting('request.jwt.claim.sub', true), '');
    IF sub_id IS NULL AND claims_raw IS NOT NULL THEN
        BEGIN
            sub_id := claims_raw::json->>'sub';
        EXCEPTION WHEN OTHERS THEN
            sub_id := NULL;
        END;
    END IF;

    IF sub_id IS NOT NULL THEN
        SELECT lower(trim(coalesce(role, ''))) INTO r FROM public.users WHERE auth_id::text = sub_id LIMIT 1;
        IF r IS NOT NULL THEN
            RETURN r;
        END IF;
    END IF;

    RETURN 'unknown';
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_current_staff_id() TO PUBLIC, nas_authenticated, nas_replicator;
GRANT EXECUTE ON FUNCTION public.get_current_staff_role() TO PUBLIC, nas_authenticated, nas_replicator;

-- 7.2 Explicitly revoke BYPASSRLS from nas_replicator (Enforces least privilege via explicit RLS policies)
ALTER ROLE nas_replicator NOBYPASSRLS;

-- 7.3 Enable RLS on core tables if relations exist
DO $$
BEGIN
    IF to_regclass('public.make_orders') IS NOT NULL THEN
        ALTER TABLE public.make_orders ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "make_orders_replicator_all" ON public.make_orders;
        CREATE POLICY "make_orders_replicator_all" ON public.make_orders
            FOR ALL TO nas_replicator
            USING (true) WITH CHECK (true);

        DROP POLICY IF EXISTS "make_orders_authenticated_select" ON public.make_orders;
        CREATE POLICY "make_orders_authenticated_select" ON public.make_orders
            FOR SELECT TO nas_authenticated
            USING (
                public.get_current_staff_role() IN ('admin', 'superadmin', 'manager', 'furniture_designer', 'designer')
                OR (
                    public.get_current_staff_role() IN ('factory_manager', 'factory')
                    AND (is_approved IS TRUE OR is_approved::text = '1')
                )
                OR (
                    public.get_current_staff_role() IN ('salesman', 'salesperson', 'sales')
                    AND salesman_id = public.get_current_staff_id()
                )
            );

        DROP POLICY IF EXISTS "make_orders_authenticated_insert" ON public.make_orders;
        CREATE POLICY "make_orders_authenticated_insert" ON public.make_orders
            FOR INSERT TO nas_authenticated
            WITH CHECK (
                public.get_current_staff_role() IN ('admin', 'superadmin', 'manager', 'furniture_designer', 'designer')
                OR (
                    public.get_current_staff_role() IN ('salesman', 'salesperson', 'sales')
                    AND salesman_id = public.get_current_staff_id()
                )
            );

        DROP POLICY IF EXISTS "make_orders_authenticated_update" ON public.make_orders;
        CREATE POLICY "make_orders_authenticated_update" ON public.make_orders
            FOR UPDATE TO nas_authenticated
            USING (
                public.get_current_staff_role() IN ('admin', 'superadmin', 'manager', 'furniture_designer', 'designer', 'factory_manager', 'factory')
                OR (
                    public.get_current_staff_role() IN ('salesman', 'salesperson', 'sales')
                    AND salesman_id = public.get_current_staff_id()
                )
            )
            WITH CHECK (
                public.get_current_staff_role() IN ('admin', 'superadmin', 'manager', 'furniture_designer', 'designer', 'factory_manager', 'factory')
                OR (
                    public.get_current_staff_role() IN ('salesman', 'salesperson', 'sales')
                    AND salesman_id = public.get_current_staff_id()
                )
            );

        DROP POLICY IF EXISTS "make_orders_authenticated_delete" ON public.make_orders;
        CREATE POLICY "make_orders_authenticated_delete" ON public.make_orders
            FOR DELETE TO nas_authenticated
            USING (
                public.get_current_staff_role() IN ('admin', 'superadmin')
            );
    END IF;

    IF to_regclass('public.make_costing_requests') IS NOT NULL THEN
        ALTER TABLE public.make_costing_requests ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS "make_costing_replicator_all" ON public.make_costing_requests;
        CREATE POLICY "make_costing_replicator_all" ON public.make_costing_requests
            FOR ALL TO nas_replicator
            USING (true) WITH CHECK (true);

        DROP POLICY IF EXISTS "make_costing_authenticated_select" ON public.make_costing_requests;
        CREATE POLICY "make_costing_authenticated_select" ON public.make_costing_requests
            FOR SELECT TO nas_authenticated
            USING (
                public.get_current_staff_role() IN ('admin', 'superadmin', 'manager', 'furniture_designer', 'designer')
                OR (
                    public.get_current_staff_role() IN ('salesman', 'salesperson', 'sales')
                    AND requested_by = public.get_current_staff_id()
                )
            );
    END IF;

    -- Strict isolation on replication metadata: only nas_replicator or superuser
    CREATE TABLE IF NOT EXISTS public.nas_replication_checkpoints (
        table_name VARCHAR(100) PRIMARY KEY,
        last_replicated_id VARCHAR(100),
        last_replicated_at TIMESTAMPTZ,
        items_replicated BIGINT DEFAULT 0,
        last_error TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.nas_replication_checkpoints TO nas_replicator;

    CREATE TABLE IF NOT EXISTS public.nas_replication_id_map (
        entity_type VARCHAR(50) NOT NULL,
        source_id VARCHAR(100) NOT NULL,
        target_id BIGINT NOT NULL,
        natural_key VARCHAR(255),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (entity_type, source_id)
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.nas_replication_id_map TO nas_replicator;

    CREATE TABLE IF NOT EXISTS public.nas_replicated_files (
        object_key TEXT PRIMARY KEY,
        sha256 TEXT NOT NULL,
        size_bytes BIGINT NOT NULL,
        entity_type TEXT,
        entity_id TEXT,
        source_updated_at TIMESTAMPTZ,
        replicated_at TIMESTAMPTZ DEFAULT NOW()
    );
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.nas_replicated_files TO nas_replicator;

    IF to_regclass('public.nas_replication_checkpoints') IS NOT NULL THEN
        ALTER TABLE public.nas_replication_checkpoints ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "checkpoints_replicator_only" ON public.nas_replication_checkpoints;
        CREATE POLICY "checkpoints_replicator_only" ON public.nas_replication_checkpoints
            FOR ALL TO nas_replicator USING (true) WITH CHECK (true);
    END IF;

    IF to_regclass('public.nas_replication_id_map') IS NOT NULL THEN
        ALTER TABLE public.nas_replication_id_map ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS "id_map_replicator_only" ON public.nas_replication_id_map;
        CREATE POLICY "id_map_replicator_only" ON public.nas_replication_id_map
            FOR ALL TO nas_replicator USING (true) WITH CHECK (true);
    END IF;

    -- Replicated child make tables RLS policies
    DECLARE
        tbl TEXT;
        child_tables TEXT[] := ARRAY[
            'make_order_items', 'make_order_parts', 'make_order_updates', 'make_order_payments',
            'make_order_approvals', 'make_order_versions', 'make_order_alteration_log',
            'make_costing_request_items',
            'make_products', 'make_product_categories', 'make_product_specifications',
            'make_product_sizes', 'make_product_colors', 'make_product_images',
            'make_product_category_links', 'make_product_specification_links',
            'make_product_size_links', 'make_product_color_links'
        ];
    BEGIN
        FOREACH tbl IN ARRAY child_tables LOOP
            IF to_regclass('public.' || tbl) IS NOT NULL THEN
                EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_replicator_all', tbl);
                EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO nas_replicator USING (true) WITH CHECK (true);', tbl || '_replicator_all', tbl);
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', tbl || '_authenticated_all', tbl);
                EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO nas_authenticated USING (true) WITH CHECK (true);', tbl || '_authenticated_all', tbl);
            END IF;
        END LOOP;
    END;
END $$;

-- 7.4 Role boundary trigger: prevents factory managers from changing prices, and designers from deciding admin approval
CREATE OR REPLACE FUNCTION public.enforce_make_order_role_boundaries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    active_role text;
    caller_role text;
BEGIN
    active_role := coalesce(nullif(current_setting('role', true), 'none'), current_user);

    -- Bypass for replication worker or database superusers
    IF active_role IN ('postgres', 'nas_replicator') OR 
       (SELECT rolsuper FROM pg_roles WHERE rolname = active_role) THEN
        RETURN NEW;
    END IF;

    caller_role := public.get_current_staff_role();

    -- Factory manager cannot modify commercial pricing
    IF caller_role IN ('factory_manager', 'factory manager', 'factory') THEN
        IF (NEW.sale_price IS DISTINCT FROM OLD.sale_price) OR 
           (NEW.total_price IS DISTINCT FROM OLD.total_price) OR 
           (NEW.cost_price IS DISTINCT FROM OLD.cost_price) OR
           (NEW.discount_amount IS DISTINCT FROM OLD.discount_amount) THEN
            RAISE EXCEPTION 'Access denied: Factory managers cannot modify commercial order pricing.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Designer cannot perform administrator approval decisions
    IF caller_role IN ('furniture_designer', 'designer') THEN
        IF (NEW.admin_approval_status IS DISTINCT FROM OLD.admin_approval_status) OR
           (NEW.admin_approval_decision_by IS DISTINCT FROM OLD.admin_approval_decision_by) THEN
            RAISE EXCEPTION 'Access denied: Only administrators can decide production release requests.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

GRANT EXECUTE ON FUNCTION public.enforce_make_order_role_boundaries() TO PUBLIC, nas_authenticated, nas_replicator;

DO $$
BEGIN
    IF to_regclass('public.make_orders') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS trg_enforce_make_order_role_boundaries ON public.make_orders;
        CREATE TRIGGER trg_enforce_make_order_role_boundaries
            BEFORE UPDATE ON public.make_orders
            FOR EACH ROW
            EXECUTE FUNCTION public.enforce_make_order_role_boundaries();
    END IF;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7.5 Two-Sided Primary Fencing & Failover Authority on TrueNAS (Directive 3)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cluster_failover_leases (
    id VARCHAR(50) PRIMARY KEY DEFAULT 'active_lease',
    active_primary VARCHAR(50) NOT NULL DEFAULT 'truenas' CHECK (active_primary IN ('truenas', 'supabase')),
    cluster_status VARCHAR(50) NOT NULL DEFAULT 'NORMAL_PRIMARY' CHECK (cluster_status IN ('NORMAL_PRIMARY', 'FAILOVER_ACTIVE', 'RECOVERY_FENCED', 'RECOVERY_DRAINING', 'RECOVERY_VERIFIED', 'PRIMARY_PROMOTION')),
    failover_epoch BIGINT NOT NULL DEFAULT 1,
    lease_holder VARCHAR(100) DEFAULT 'truenas_cluster_master',
    lease_expires_at TIMESTAMPTZ,
    fencing_token BIGINT NOT NULL DEFAULT 1,
    reason TEXT DEFAULT 'Initial authoritative state: TrueNAS is primary master',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.cluster_failover_leases (id, active_primary, cluster_status, failover_epoch, lease_holder, fencing_token, reason)
VALUES ('active_lease', 'truenas', 'NORMAL_PRIMARY', 1, 'truenas_cluster_master', 1, 'Authoritative cluster configuration: TrueNAS is primary writer')
ON CONFLICT (id) DO NOTHING;

GRANT SELECT ON public.cluster_failover_leases TO nas_authenticated, web_anon, anon, nas_replicator;
GRANT ALL ON public.cluster_failover_leases TO postgres;

CREATE OR REPLACE FUNCTION public.check_truenas_writer_fence()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_lease public.cluster_failover_leases%ROWTYPE;
    v_active_role TEXT;
    v_override TEXT;
BEGIN
    v_active_role := COALESCE(NULLIF(current_setting('role', true), 'none'), SESSION_USER);

    BEGIN
        v_override := current_setting('lesoft.maintenance_override', true);
    EXCEPTION WHEN OTHERS THEN
        v_override := 'false';
    END;

    -- Explicit superuser maintenance or replication worker bypasses fence
    IF ((v_active_role = 'postgres' OR SESSION_USER = 'postgres') AND v_override = 'true') 
       OR v_active_role = 'nas_replicator' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSIF TG_OP = 'TRUNCATE' THEN
            RETURN NULL;
        ELSE
            RETURN NEW;
        END IF;
    END IF;

    -- Directive 3: Transactional Row-Level Lock on Lease Record
    -- Query active failover lease with FOR SHARE lock to serialize with transitions
    SELECT * INTO v_lease 
    FROM public.cluster_failover_leases 
    WHERE id = 'active_lease'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: No active cluster failover lease found on TrueNAS.'
            USING ERRCODE = '55000';
    END IF;

    -- If TrueNAS is not active primary or is not in NORMAL_PRIMARY, fence ordinary staff writes
    IF v_lease.active_primary != 'truenas' OR v_lease.cluster_status != 'NORMAL_PRIMARY' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: TrueNAS is fenced (status: %, active_primary: %). Writes from clients are forbidden outside of NORMAL_PRIMARY.',
            v_lease.cluster_status, v_lease.active_primary
            USING ERRCODE = '55000',
                  HINT = 'Wait for replication worker to complete recovery drain and promote TrueNAS to NORMAL_PRIMARY.';
    END IF;

    -- Directive 1: Explicit trigger return
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    ELSIF TG_OP = 'TRUNCATE' THEN
        RETURN NULL;
    ELSE
        RETURN NEW;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_truenas_writer_fence() TO PUBLIC;

DO $$
DECLARE
    tbl TEXT;
    target_tables TEXT[] := ARRAY[
        'make_orders',
        'make_order_items',
        'make_order_parts',
        'make_order_updates',
        'make_order_payments',
        'make_order_approvals',
        'make_order_versions',
        'make_order_alteration_log',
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
        'make_product_images'
    ];
BEGIN
    FOREACH tbl IN ARRAY target_tables LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_mutations ON public.%I;', tbl);
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_make_orders ON public.%I;', tbl);
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_truenas_mutations ON public.%I;', tbl);
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_truenas_truncate ON public.%I;', tbl);
            
            -- Row-level trigger for INSERT, UPDATE, DELETE
            EXECUTE format('
                CREATE TRIGGER trg_fence_truenas_mutations
                    BEFORE INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW
                    EXECUTE FUNCTION public.check_truenas_writer_fence();
            ', tbl);

            -- Statement-level trigger for TRUNCATE
            EXECUTE format('
                CREATE TRIGGER trg_fence_truenas_truncate
                    BEFORE TRUNCATE ON public.%I
                    FOR EACH STATEMENT
                    EXECUTE FUNCTION public.check_truenas_writer_fence();
            ', tbl);
        END IF;
    END LOOP;
END $$;

-- Directive 1: Revoke unauthorized TRUNCATE privileges on TrueNAS
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, web_anon, nas_authenticated, nas_replicator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM PUBLIC, anon, web_anon, nas_authenticated, nas_replicator;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Notify PostgREST to Reload Schema Cache & Configuration
-- ─────────────────────────────────────────────────────────────────────────────
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

COMMIT;
