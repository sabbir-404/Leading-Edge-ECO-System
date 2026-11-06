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

SET ROLE test_fenced_client;
INSERT INTO public.make_orders (order_number, furniture_name, customer_name, designer_name) 
VALUES ('TEST-FENCE-002', 'Fenced Table 2', 'Bob', 'Designer Review');
RESET ROLE;
