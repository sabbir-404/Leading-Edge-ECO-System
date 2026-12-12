-- LE-SOFT ERP PostgreSQL 16 Rollback Script: 007 & 008
-- Purpose: Reverses Migration 008 (scoped admin RPCs & session/throttle tables)
--          and Migration 007 (added RLS policies) cleanly inside a transaction,
--          WITHOUT dropping pre-existing le_portal_private.portal_authenticate_staff
--          or mutating core ERP business data.
--
-- IMPORTANT OPERATOR NOTE:
--   1. Before rolling back database security hardening, switch PostgREST back to
--      its pre-cutover role if reverting temporarily, OR prefer restoring the
--      verified pre-cutover pg_dump + globals backup (`OFF_NAS_RESTORE_VERIFIED`)
--      if full grant-state reversal is required.
--   2. Run with: psql -v ON_ERROR_STOP=1 -f 007_and_008_rollback.sql

BEGIN;

-- 1. Drop Migration 008 public scoped admin RPCs
DROP FUNCTION IF EXISTS public.erp_clear_database_section(text, text, text);
DROP FUNCTION IF EXISTS public.erp_get_device_sessions(text);
DROP FUNCTION IF EXISTS public.erp_kick_user_session(text, integer);
DROP FUNCTION IF EXISTS public.erp_delete_billing_customer(text, integer);
DROP FUNCTION IF EXISTS public.erp_delete_user_group(text, integer);
DROP FUNCTION IF EXISTS public.erp_update_user_group(text, integer, text, text, jsonb, boolean);
DROP FUNCTION IF EXISTS public.erp_create_user_group(text, text, text, jsonb);
DROP FUNCTION IF EXISTS public.erp_delete_user(text, integer);
DROP FUNCTION IF EXISTS public.erp_update_user(text, integer, text, text, integer, boolean, text, text, integer, text);
DROP FUNCTION IF EXISTS public.erp_create_user(text, text, text, text, text, integer, text, text);
DROP FUNCTION IF EXISTS public.erp_change_user_password(text, integer, text, text);
DROP FUNCTION IF EXISTS public.erp_verify_admin_password(text, text);
DROP FUNCTION IF EXISTS public.erp_revoke_operator_session(text);
DROP FUNCTION IF EXISTS public.erp_authenticate_operator(text, text, text, text, text);

-- 2. Drop Migration 008 private helpers & tables (preserve le_portal_private.portal_authenticate_staff)
DROP FUNCTION IF EXISTS le_portal_private.erp_clear_throttle(text, text);
DROP FUNCTION IF EXISTS le_portal_private.erp_record_throttle_failure(text, text, timestamptz);
DROP FUNCTION IF EXISTS le_portal_private.erp_is_throttle_locked(text, text, timestamptz);
DROP FUNCTION IF EXISTS le_portal_private.erp_write_audit_log(text, text, text, text, text, text);
DROP FUNCTION IF EXISTS le_portal_private.erp_require_session_actor(text, text[], text);
DROP FUNCTION IF EXISTS le_portal_private.erp_hash_password(text);
DROP FUNCTION IF EXISTS le_portal_private.erp_verify_password_hash(text, text);

DROP TABLE IF EXISTS le_portal_private.erp_operator_sessions;
DROP TABLE IF EXISTS le_portal_private.auth_throttle;

-- 3. Drop Migration 007 RLS policies added on voucher_types, make_product_categories, nas_client_registry & runtime tables
DROP POLICY IF EXISTS voucher_types_nas_auth_rw ON public.voucher_types;
DROP POLICY IF EXISTS voucher_types_erp_runtime_rw ON public.voucher_types;
DROP POLICY IF EXISTS voucher_types_readonly_select ON public.voucher_types;
DROP POLICY IF EXISTS voucher_types_backup_select ON public.voucher_types;

DROP POLICY IF EXISTS make_product_categories_nas_auth_rw ON public.make_product_categories;
DROP POLICY IF EXISTS make_product_categories_erp_runtime_rw ON public.make_product_categories;
DROP POLICY IF EXISTS make_product_categories_readonly_select ON public.make_product_categories;
DROP POLICY IF EXISTS make_product_categories_replicator_rw ON public.make_product_categories;
DROP POLICY IF EXISTS make_product_categories_backup_select ON public.make_product_categories;

DROP POLICY IF EXISTS nas_client_registry_backup_select ON public.nas_client_registry;

DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN
        SELECT schemaname, tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND policyname LIKE '%\_erp\_runtime\_rw' ESCAPE '\'
    LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
    END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

COMMIT;
