-- ============================================================================
-- Migration 077: Enforce Service-Role Boundary on make_orders
-- ============================================================================
-- STATUS: PREPARED FOR ADMINISTRATIVE REVIEW — DO NOT AUTO-APPLY
--
-- Context:
-- Ensures that even if Migration 076 was previously executed with broad
-- 'authenticated' permissions, this forward-fix migration idempotently revokes
-- all privileges on make_orders from PUBLIC, anon, and authenticated roles.
-- Direct client access is disabled in favor of the least-privilege cloud staff
-- gateway (make-data-gateway) which operates exclusively under service_role.
-- ============================================================================

-- 1. Revoke public, anonymous, and direct authenticated role permissions
REVOKE ALL PRIVILEGES ON TABLE public.make_orders FROM PUBLIC, anon, authenticated;

-- 2. Grant least-privilege DML explicitly to service_role for edge gateway
GRANT SELECT, INSERT, UPDATE, DELETE ON public.make_orders TO service_role;

-- 3. Notify PostgREST to reload schema cache
NOTIFY pgrst, 'reload schema';

