-- ============================================================================
-- Migration 20261104_secure_users_table.sql
-- Harden public.users against credential exposure (Phase B1)
-- ============================================================================
-- Context:
-- Database security audit identified that table-level SELECT on public.users
-- allowed authenticated PostgREST users to read password_hash and salt columns.
--
-- This migration:
-- 1. Revokes all table-level privileges from PUBLIC, anon, authenticated.
-- 2. Grants column-level SELECT on safe profile columns only to authenticated.
-- 3. Strictly withholds password_hash from anon and authenticated roles.
-- 4. Grants full privileges exclusively to service_role (privileged backend).
-- 5. Enables Row Level Security with least-privilege policies.
-- ============================================================================

DO $$
BEGIN
    -- 1. Ensure RLS is active on public.users
    ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

    -- 2. Revoke all existing table-level permissions from untrusted/client roles
    REVOKE ALL PRIVILEGES ON TABLE public.users FROM PUBLIC, anon, authenticated;

    -- 3. Grant column-level SELECT on safe user identity and display columns
    -- password_hash is intentionally and strictly EXCLUDED.
    GRANT SELECT (
        id,
        username,
        full_name,
        role,
        group_id,
        email,
        phone,
        is_active,
        auth_id,
        is_online,
        device_type,
        last_active_at,
        created_at
    ) ON TABLE public.users TO authenticated;

    -- 4. Retain full access for the privileged service_role
    GRANT ALL PRIVILEGES ON TABLE public.users TO service_role;

    -- 5. Grant sequence usage to service_role
    IF EXISTS (
        SELECT 1 FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S' AND c.relname = 'users_id_seq'
    ) THEN
        GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.users_id_seq TO service_role;
    END IF;

    -- 6. Clean up legacy broad policies and establish strict RLS
    DROP POLICY IF EXISTS "Authenticated users can read users" ON public.users;
    DROP POLICY IF EXISTS "Admins can manage users" ON public.users;
    DROP POLICY IF EXISTS "users_read_authenticated" ON public.users;
    DROP POLICY IF EXISTS "users_admin_manage" ON public.users;
    DROP POLICY IF EXISTS "users_service_role_all" ON public.users;

    -- Service role bypass / full access policy
    CREATE POLICY "users_service_role_all"
        ON public.users
        FOR ALL
        TO service_role
        USING (true)
        WITH CHECK (true);

    -- Authenticated users can view active user profiles (directory lookup)
    -- Column-level grants above ensure password_hash can never be selected.
    CREATE POLICY "users_read_authenticated"
        ON public.users
        FOR SELECT
        TO authenticated
        USING (is_active = 1 OR auth_id = auth.uid());

END $$;

-- 7. Notify PostgREST to refresh its schema and permissions cache
NOTIFY pgrst, 'reload schema';

