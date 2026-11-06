-- ============================================================================
-- scripts/verify-supabase-make-privileges.sql
-- ============================================================================
-- Read-Only Verification Script for Supabase Cloud Database & Storage Security
--
-- PURPOSE:
-- Allows administrators and DBAs to inspect and verify that:
--   1. Direct access to make_* tables is completely revoked from PUBLIC, anon, and authenticated.
--   2. All make_* tables have Row-Level Security (RLS) enabled.
--   3. All make_* RLS policies restrict operations exclusively to service_role (Cloud Gateway).
--   4. The private security definer function app_private.can_read_make_storage_object
--      resides strictly in app_private, is absent from public, and cannot be invoked by anon/public.
--   5. Storage RLS policies for make-order-files enforce strict role and object-type isolation.
--
-- RUN INSTRUCTIONS:
-- Execute via Supabase SQL Editor or psql:
-- psql -h db.ildkkgjrolcjijwfokek.supabase.co -U postgres -d postgres -f scripts/verify-supabase-make-privileges.sql
-- ============================================================================

\echo '=== 1. VERIFYING ZERO DIRECT ACCESS FROM PUBLIC, ANON, AUTHENTICATED ON MAKE TABLES ==='
-- Expected: 0 rows returned
SELECT 
    grantee,
    table_schema,
    table_name,
    privilege_type
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND table_name LIKE 'make_%'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
ORDER BY table_name, grantee, privilege_type;

\echo '=== 2. VERIFYING ROW LEVEL SECURITY STATUS ON ALL MAKE TABLES ==='
-- Expected: All tables must show rls_enabled = true
SELECT 
    schemaname,
    tablename,
    rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename LIKE 'make_%'
ORDER BY tablename;

\echo '=== 3. VERIFYING RLS POLICIES ON MAKE TABLES (MUST BE SERVICE_ROLE ONLY) ==='
SELECT 
    schemaname,
    tablename,
    policyname,
    roles,
    cmd
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename LIKE 'make_%'
ORDER BY tablename, policyname;

\echo '=== 4. VERIFYING STORAGE SECURITY DEFINER FUNCTION ISOLATION ==='
-- Expected: 0 functions in public; 1 function in app_private with prosecdef = true
SELECT 
    n.nspname AS schema_name,
    p.proname AS function_name,
    p.prosecdef AS is_security_definer,
    pg_get_function_arguments(p.oid) AS argument_signature,
    p.prosrc AS function_body_preview
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.proname = 'can_read_make_storage_object'
ORDER BY n.nspname;

\echo '=== 5. VERIFYING ZERO ANONYMOUS / PUBLIC PRIVILEGES ON APP_PRIVATE FUNCTIONS ==='
-- Expected: 0 rows returned
SELECT 
    grantee,
    routine_schema,
    routine_name,
    privilege_type
FROM information_schema.routine_privileges
WHERE routine_schema = 'app_private'
  AND grantee IN ('PUBLIC', 'anon')
ORDER BY routine_name;

\echo '=== 6. VERIFYING STORAGE OBJECTS RLS POLICIES FOR MAKE-ORDER-FILES ==='
SELECT 
    schemaname,
    tablename,
    policyname,
    roles,
    cmd
FROM pg_policies
WHERE schemaname = 'storage'
  AND tablename = 'objects'
  AND policyname LIKE '%make%'
ORDER BY policyname;

\echo '=== SUPABASE PRIVILEGES VERIFICATION COMPLETE ==='

