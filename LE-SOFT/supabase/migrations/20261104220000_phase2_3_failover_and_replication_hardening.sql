-- ============================================================================
-- Migration: 20261104220000_phase2_3_failover_and_replication_hardening.sql
-- Description: LE-SOFT Phase 2.3 Single-Writer Fencing & Distinguishable Failover Protocol
-- Target: Supabase Cloud & TrueNAS PostgreSQL Replica
-- ============================================================================

-- 1. Cluster Failover Lease Table (Single-Writer Global Authority)
CREATE TABLE IF NOT EXISTS public.cluster_failover_leases (
    id VARCHAR(50) PRIMARY KEY DEFAULT 'active_lease',
    active_primary VARCHAR(50) NOT NULL DEFAULT 'truenas' CHECK (active_primary IN ('truenas', 'supabase')),
    failover_epoch BIGINT NOT NULL DEFAULT 1,
    lease_holder VARCHAR(100) DEFAULT 'truenas_cluster_master',
    lease_expires_at TIMESTAMPTZ,
    fencing_token BIGINT NOT NULL DEFAULT 1,
    reason TEXT DEFAULT 'Initial authoritative state: TrueNAS is primary master',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Ensure default initial row exists
INSERT INTO public.cluster_failover_leases (id, active_primary, failover_epoch, lease_holder, fencing_token, reason)
VALUES ('active_lease', 'truenas', 1, 'truenas_cluster_master', 1, 'Authoritative cluster configuration: TrueNAS is primary writer')
ON CONFLICT (id) DO NOTHING;

-- 2. Durable Failover Recovery Records (Distinguishable Failover Mutations)
CREATE TABLE IF NOT EXISTS public.failover_recovery_records (
    operation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    failover_epoch BIGINT NOT NULL,
    recovery_batch_id VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50) NOT NULL,
    natural_key VARCHAR(255) NOT NULL,
    origin_app VARCHAR(50) NOT NULL, -- 'le_soft_desktop', 'wordpress_portal', etc.
    origin_client_id VARCHAR(100) NOT NULL,
    record_version BIGINT NOT NULL DEFAULT 1,
    operation VARCHAR(20) NOT NULL CHECK (operation IN ('insert', 'update', 'upsert', 'delete')),
    payload JSONB NOT NULL,
    recovery_status VARCHAR(50) NOT NULL DEFAULT 'staged' CHECK (recovery_status IN ('staged', 'applied', 'quarantined', 'rejected')),
    quarantine_reason TEXT,
    applied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_failover_recovery_batch 
    ON public.failover_recovery_records (recovery_batch_id, failover_epoch, recovery_status);

CREATE INDEX IF NOT EXISTS idx_failover_recovery_lookup 
    ON public.failover_recovery_records (entity_type, natural_key, record_version);

-- 3. Global Single-Writer Fencing Trigger Function
CREATE OR REPLACE FUNCTION public.check_single_writer_fence()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_lease public.cluster_failover_leases%ROWTYPE;
    v_active_role TEXT;
    v_jwt_role TEXT;
BEGIN
    v_active_role := COALESCE(current_setting('role', true), SESSION_USER);
    v_jwt_role := COALESCE(current_setting('request.jwt.claim.role', true), '');

    -- Direct migration scripts, superuser, replication worker, or explicit service_role calls bypass fence
    IF v_active_role IN ('postgres', 'service_role', 'nas_replicator') OR v_jwt_role = 'service_role' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Query active failover lease
    SELECT * INTO v_lease 
    FROM public.cluster_failover_leases 
    WHERE id = 'active_lease'
    LIMIT 1;

    -- If TrueNAS is the designated active primary, direct client writes to Supabase are forbidden
    IF v_lease.active_primary = 'truenas' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Direct client writes to Supabase are fenced to prevent split-brain.'
            USING ERRCODE = '55000', -- object_not_in_prerequisite_state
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

-- Apply single-writer fence trigger to make_orders
DROP TRIGGER IF EXISTS trg_fence_make_orders ON public.make_orders;
CREATE TRIGGER trg_fence_make_orders
    BEFORE INSERT OR UPDATE OR DELETE ON public.make_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.check_single_writer_fence();

-- 4. RLS & Permissions
ALTER TABLE public.cluster_failover_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.failover_recovery_records ENABLE ROW LEVEL SECURITY;

-- Permissions on cluster_failover_leases
GRANT SELECT ON public.cluster_failover_leases TO anon, authenticated, nas_replicator, service_role;
GRANT ALL ON public.cluster_failover_leases TO service_role;

DROP POLICY IF EXISTS cluster_leases_read_all ON public.cluster_failover_leases;
CREATE POLICY cluster_leases_read_all 
    ON public.cluster_failover_leases 
    FOR SELECT 
    USING (true);

DROP POLICY IF EXISTS cluster_leases_admin_write ON public.cluster_failover_leases;
CREATE POLICY cluster_leases_admin_write 
    ON public.cluster_failover_leases 
    FOR ALL 
    TO service_role 
    USING (true) 
    WITH CHECK (true);

-- Permissions on failover_recovery_records
GRANT SELECT, INSERT ON public.failover_recovery_records TO authenticated;
GRANT ALL ON public.failover_recovery_records TO service_role, nas_replicator;

DROP POLICY IF EXISTS failover_records_insert_auth ON public.failover_recovery_records;
CREATE POLICY failover_records_insert_auth 
    ON public.failover_recovery_records 
    FOR INSERT 
    TO authenticated 
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.cluster_failover_leases 
            WHERE id = 'active_lease' 
              AND active_primary = 'supabase' 
              AND (lease_expires_at IS NULL OR lease_expires_at > NOW())
        )
    );

DROP POLICY IF EXISTS failover_records_read_auth ON public.failover_recovery_records;
CREATE POLICY failover_records_read_auth 
    ON public.failover_recovery_records 
    FOR SELECT 
    TO authenticated 
    USING (true);

DROP POLICY IF EXISTS failover_records_replicator_all ON public.failover_recovery_records;
CREATE POLICY failover_records_replicator_all 
    ON public.failover_recovery_records 
    FOR ALL 
    TO nas_replicator 
    USING (true) 
    WITH CHECK (true);
