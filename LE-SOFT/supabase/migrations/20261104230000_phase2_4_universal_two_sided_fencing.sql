-- ============================================================================
-- Migration: 20261104230000_phase2_4_universal_two_sided_fencing.sql
-- Description: LE-SOFT Phase 2.4 Universal Mutation Fencing & Hardened Failover Records
-- Target: Supabase Cloud PostgreSQL
-- ============================================================================

BEGIN;

-- 1. Ensure cluster_failover_leases table structure has status column
ALTER TABLE IF EXISTS public.cluster_failover_leases 
    ADD COLUMN IF NOT EXISTS cluster_status VARCHAR(50) NOT NULL DEFAULT 'NORMAL_PRIMARY';

-- 2. Enhanced Global Single-Writer Fencing Function
-- Replaces previous check_single_writer_fence to eliminate blanket service_role exemption.
-- Privileged gateway connections and staff connections must strictly obey single-writer fencing.
-- Only explicit superuser maintenance (lesoft.maintenance_override = 'true') or nas_replicator bypasses.
CREATE OR REPLACE FUNCTION public.check_single_writer_fence()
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

    -- Only allow bypass if explicit superuser maintenance override is configured in session,
    -- or if the connection is the authoritative replication worker
    BEGIN
        v_override := current_setting('lesoft.maintenance_override', true);
    EXCEPTION WHEN OTHERS THEN
        v_override := 'false';
    END;

    IF ((v_active_role = 'postgres' OR SESSION_USER = 'postgres') AND v_override = 'true') 
       OR v_active_role = 'nas_replicator' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Query active failover lease
    SELECT * INTO v_lease 
    FROM public.cluster_failover_leases 
    WHERE id = 'active_lease'
    LIMIT 1;

    -- If lease is missing, fence all writes to protect cluster integrity
    IF NOT FOUND THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: No active cluster failover lease found. Supabase is fenced.'
            USING ERRCODE = '55000',
                  HINT = 'Initialize public.cluster_failover_leases with authoritative master configuration.';
    END IF;

    -- If TrueNAS is the designated active primary, all mutations to Supabase are forbidden
    IF v_lease.active_primary != 'supabase' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Direct client writes to Supabase are fenced to prevent split-brain.'
            USING ERRCODE = '55000',
                  HINT = 'Buffer writes in local SQLite outbox until TrueNAS connection is restored or failover lease is granted.';
    END IF;

    -- If Supabase is designated active primary, ensure lease has not expired
    IF v_lease.lease_expires_at IS NOT NULL AND v_lease.lease_expires_at < NOW() THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase failover lease expired at %. Write fenced to prevent stale split-brain.', v_lease.lease_expires_at
            USING ERRCODE = '55000',
                  HINT = 'Renew cluster failover lease before attempting further failover writes.';
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_single_writer_fence() TO PUBLIC;

-- 3. Universal Mutation Fencing across all 20 make_* tables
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
            EXECUTE format('
                CREATE TRIGGER trg_fence_mutations
                    BEFORE INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW
                    EXECUTE FUNCTION public.check_single_writer_fence();
            ', tbl);
        END IF;
    END LOOP;
END $$;

-- 4. Harden Failover Recovery Records (Directive 4)
-- Staff (authenticated) must NEVER directly insert or modify recovery records.
-- Only server-side orchestrator (service_role) or replication worker (nas_replicator) may write.
REVOKE INSERT, UPDATE, DELETE ON public.failover_recovery_records FROM authenticated, anon, PUBLIC;
DROP POLICY IF EXISTS failover_records_insert_auth ON public.failover_recovery_records;

-- Authenticated staff may only SELECT failover records for audit verification
GRANT SELECT ON public.failover_recovery_records TO authenticated;

COMMIT;
