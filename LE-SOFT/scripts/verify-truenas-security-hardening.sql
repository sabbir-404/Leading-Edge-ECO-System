-- ============================================================================
-- scripts/verify-truenas-security-hardening.sql
-- ============================================================================
-- Read-Only Verification Script for TrueNAS PostgreSQL Hardening
--
-- PURPOSE:
-- Allows administrators and DBAs to inspect and verify the effective access
-- control lists (ACLs), roles, default privileges, and column-level protections
-- applied by scripts/truenas-security-hardening.sql without mutating state.
--
-- RUN INSTRUCTIONS:
-- psql -h 100.88.85.6 -U postgres -d postgres -f scripts/verify-truenas-security-hardening.sql
-- ============================================================================

\echo '=== 1. VERIFYING ROLES, MEMBERSHIPS & NOBYPASSRLS ==='
SELECT 
    r.rolname,
    r.rolsuper,
    r.rolbypassrls,
    r.rolinherit,
    r.rolcanlogin,
    ARRAY(
        SELECT b.rolname 
        FROM pg_auth_members m 
        JOIN pg_roles b ON m.roleid = b.oid 
        WHERE m.member = r.oid
    ) AS granted_roles
FROM pg_roles r
WHERE r.rolname IN ('web_anon', 'nas_authenticated', 'nas_replicator', 'authenticator')
ORDER BY r.rolname;

\echo '=== 2. VERIFYING ZERO UNAUTHENTICATED TABLE/VIEW ACCESS (SHOULD RETURN 0 ROWS) ==='
SELECT 
    grantee,
    table_schema,
    table_name,
    privilege_type
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND grantee IN ('PUBLIC', 'anon', 'web_anon')
ORDER BY table_name, privilege_type;

\echo '=== 3. VERIFYING ZERO UNAUTHENTICATED SEQUENCE ACCESS (SHOULD RETURN 0 ROWS) ==='
SELECT 
    grantee,
    object_schema AS sequence_schema,
    object_name AS sequence_name,
    privilege_type
FROM information_schema.usage_privileges
WHERE object_schema = 'public'
  AND object_type = 'SEQUENCE'
  AND grantee IN ('PUBLIC', 'anon', 'web_anon')
ORDER BY sequence_name, privilege_type;

\echo '=== 4. VERIFYING USERS TABLE COLUMN-LEVEL GRANTS (MUST NOT INCLUDE PASSWORD) ==='
SELECT 
    grantee,
    table_name,
    column_name,
    privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'users'
  AND grantee = 'nas_authenticated'
ORDER BY column_name;

\echo '=== 5. VERIFYING DEFAULT PRIVILEGES CONFIGURED FOR CREATOR ROLES ==='
SELECT 
    pg_get_userbyid(d.defaclrole) AS creator_role,
    d.defaclobjtype AS object_type,
    n.nspname AS schema_name,
    d.defaclacl AS acl_expression
FROM pg_default_acl d
JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE n.nspname = 'public';

\echo '=== 6. VERIFYING NAS_REPLICATOR LEAST-PRIVILEGE GRANTS ==='
SELECT 
    table_name,
    string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND grantee = 'nas_replicator'
GROUP BY table_name
ORDER BY table_name;

\echo '=== 7. POSTGREST ANONYMOUS ROLE ACCESS SIMULATION (MUST FAIL WITH PERMISSION DENIED) ==='
DO $$
DECLARE
    err_msg TEXT;
    err_code TEXT;
BEGIN
    -- Switch to web_anon
    PERFORM set_config('role', 'web_anon', true);
    
    BEGIN
        EXECUTE 'SELECT count(*) FROM public.make_orders';
        RAISE EXCEPTION 'CRITICAL SECURITY FAILURE: web_anon was able to read public.make_orders!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'CONFIRMED: web_anon successfully denied access to public.make_orders (insufficient_privilege).';
    END;

    BEGIN
        EXECUTE 'SELECT count(*) FROM public.users';
        RAISE EXCEPTION 'CRITICAL SECURITY FAILURE: web_anon was able to read public.users!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'CONFIRMED: web_anon successfully denied access to public.users (insufficient_privilege).';
    END;

    -- Reset role
    PERFORM set_config('role', 'none', true);
END $$;

\echo '=== 8. VERIFYING ROW LEVEL SECURITY STATUS (SHOULD BE ENABLED) ==='
SELECT 
    schemaname,
    tablename,
    rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN ('make_orders', 'make_costing_requests', 'nas_replication_checkpoints', 'nas_replication_id_map')
ORDER BY tablename;

\echo '=== 9. VERIFYING ROW LEVEL SECURITY POLICIES ==='
SELECT 
    schemaname,
    tablename,
    policyname,
    roles,
    cmd,
    qual
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('make_orders', 'make_costing_requests', 'nas_replication_checkpoints')
ORDER BY tablename, policyname;

\echo '=== 10. VERIFYING ROLE BOUNDARY TRIGGER ON MAKE_ORDERS ==='
SELECT 
    tgname AS trigger_name,
    relname AS table_name,
    proname AS function_name,
    CASE tgenabled 
        WHEN 'O' THEN 'ENABLED'
        WHEN 'D' THEN 'DISABLED'
        ELSE tgenabled::text
    END AS trigger_status
FROM pg_trigger trg
JOIN pg_class cls ON trg.tgrelid = cls.oid
JOIN pg_proc prc ON trg.tgfoid = prc.oid
WHERE cls.relname = 'make_orders'
  AND trg.tgname = 'trg_enforce_make_order_role_boundaries';

\echo '=== 11. VERIFYING SECURITY DEFINER HELPER FUNCTIONS ==='
SELECT 
    proname AS function_name,
    prosecdef AS is_security_definer,
    provolatile AS volatility,
    pg_get_function_arguments(oid) AS arguments
FROM pg_proc
WHERE pronamespace = 'public'::regnamespace
  AND proname IN ('get_current_staff_id', 'get_current_staff_role', 'enforce_make_order_role_boundaries')
ORDER BY proname;

\echo '=== VERIFICATION COMPLETE ==='

