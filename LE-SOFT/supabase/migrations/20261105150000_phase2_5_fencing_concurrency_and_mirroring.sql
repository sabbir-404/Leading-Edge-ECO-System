-- ============================================================================
-- Migration: 20261105150000_phase2_5_fencing_concurrency_and_mirroring.sql
-- Description: LE-SOFT Phase 2.5 Symmetrical Fencing Correctness, Concurrency Row-Locking,
--              Lease Epoch Hardening, TRUNCATE Protection & Cloud Mirror Continuity
-- Target: Supabase Cloud PostgreSQL
-- ============================================================================

BEGIN;

-- 1. Ensure maximum lease duration boundary column and defaults
ALTER TABLE IF EXISTS public.cluster_failover_leases
    ADD COLUMN IF NOT EXISTS max_duration_seconds INTEGER NOT NULL DEFAULT 3600;

-- 2. Enhanced Single-Writer Fencing Function with FOR SHARE Concurrency Locking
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
    v_mirror_ingest TEXT;
    v_client_epoch_str TEXT;
    v_client_epoch INTEGER;
    v_headers JSON;
BEGIN
    v_active_role := COALESCE(NULLIF(current_setting('role', true), 'none'), SESSION_USER);

    -- Check maintenance override
    BEGIN
        v_override := current_setting('lesoft.maintenance_override', true);
    EXCEPTION WHEN OTHERS THEN
        v_override := 'false';
    END;

    -- Check mirror ingestion context
    BEGIN
        v_mirror_ingest := current_setting('lesoft.mirror_ingest', true);
    EXCEPTION WHEN OTHERS THEN
        v_mirror_ingest := 'false';
    END;

    -- Superuser maintenance override bypass
    IF (v_active_role = 'postgres' OR SESSION_USER = 'postgres') AND v_override = 'true' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSIF TG_OP = 'TRUNCATE' THEN
            RETURN NULL;
        ELSE
            RETURN NEW;
        END IF;
    END IF;

    -- Directive 3: Transactional Row-Level Lock on Lease Record
    -- SELECT ... FOR SHARE acquires a shared lock that prevents concurrent lease transitions
    -- (which require exclusive FOR UPDATE lock) from completing until this business transaction commits or rolls back.
    SELECT * INTO v_lease 
    FROM public.cluster_failover_leases 
    WHERE id = 'active_lease'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: No active cluster failover lease found. Supabase is fenced.'
            USING ERRCODE = '55000',
                  HINT = 'Initialize public.cluster_failover_leases with authoritative configuration.';
    END IF;

    -- Directive 5: Authorized TrueNAS Forward Mirror Ingestion
    -- When TrueNAS is authoritative primary, the dedicated replication identity (nas_replicator)
    -- or verified mirror ingest context is authorized to ingest already-committed TrueNAS records into the cloud standby.
    IF (v_active_role = 'nas_replicator' OR v_mirror_ingest = 'true') AND v_lease.active_primary = 'truenas' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSIF TG_OP = 'TRUNCATE' THEN
            RETURN NULL;
        ELSE
            RETURN NEW;
        END IF;
    END IF;

    -- Directive 2: Strict Lease & Cluster State Validation
    -- Cloud failover business writes require active_primary = 'supabase'
    IF v_lease.active_primary IS DISTINCT FROM 'supabase' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Direct client writes to Supabase are fenced to prevent split-brain.'
            USING ERRCODE = '55000',
                  HINT = 'Buffer writes in local SQLite outbox until TrueNAS connection is restored or failover lease is granted.';
    END IF;

    -- Require cluster_status = 'FAILOVER_ACTIVE'
    IF v_lease.cluster_status IS DISTINCT FROM 'FAILOVER_ACTIVE' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase cluster status is "%". Cloud failover writes strictly require status "FAILOVER_ACTIVE".',
            COALESCE(v_lease.cluster_status, 'UNKNOWN')
            USING ERRCODE = '55000';
    END IF;

    -- Require non-NULL, unexpired lease
    IF v_lease.lease_expires_at IS NULL THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase failover lease has NULL expiry. Indefinite authorization is forbidden.'
            USING ERRCODE = '55000',
                  HINT = 'A valid failover lease must have an explicit expiration timestamp.';
    END IF;

    IF NOW() > v_lease.lease_expires_at THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase failover lease expired at %. Write fenced to prevent stale split-brain.', v_lease.lease_expires_at
            USING ERRCODE = '55000',
                  HINT = 'Renew cluster failover lease before attempting further failover writes.';
    END IF;

    -- Enforce maximum failover lease duration (60 minutes)
    IF v_lease.lease_expires_at > (NOW() + (v_lease.max_duration_seconds || ' seconds')::INTERVAL) THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Supabase failover lease duration exceeds maximum allowed limit (% seconds).', v_lease.max_duration_seconds
            USING ERRCODE = '55000';
    END IF;

    -- Extract client epoch from session setting or HTTP request headers
    BEGIN
        v_client_epoch_str := current_setting('lesoft.client_epoch', true);
    EXCEPTION WHEN OTHERS THEN
        v_client_epoch_str := NULL;
    END;

    IF v_client_epoch_str IS NULL OR v_client_epoch_str = '' THEN
        BEGIN
            v_headers := current_setting('request.headers', true)::JSON;
            v_client_epoch_str := v_headers->>'x-failover-epoch';
        EXCEPTION WHEN OTHERS THEN
            v_client_epoch_str := NULL;
        END;
    END IF;

    -- Require valid, mandatory client epoch
    IF v_client_epoch_str IS NULL OR v_client_epoch_str = '' THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Mandatory client failover epoch was not provided.'
            USING ERRCODE = '55000',
                  HINT = 'Supply x-failover-epoch header or set lesoft.client_epoch parameter.';
    END IF;

    BEGIN
        v_client_epoch := v_client_epoch_str::INTEGER;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Malformed client failover epoch "%". Positive integer required.', v_client_epoch_str
            USING ERRCODE = '55000';
    END;

    IF v_client_epoch <= 0 THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Invalid client failover epoch %. Positive integer required.', v_client_epoch
            USING ERRCODE = '55000';
    END IF;

    IF v_client_epoch != v_lease.failover_epoch THEN
        RAISE EXCEPTION 'FENCED_WRITE_ERROR: Stale failover epoch: client supplied %, active cluster epoch is %.',
            v_client_epoch, v_lease.failover_epoch
            USING ERRCODE = '55000',
                  HINT = 'Synchronize cluster state and update local failover epoch before writing.';
    END IF;

    -- Directive 1: Explicit Trigger Return
    -- For row-level DELETE, return OLD. For TRUNCATE, return NULL. Otherwise return NEW.
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    ELSIF TG_OP = 'TRUNCATE' THEN
        RETURN NULL;
    ELSE
        RETURN NEW;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_single_writer_fence() TO PUBLIC;

-- 3. Universal Row-Level & Statement-Level Triggers across all 20 make_* relations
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
            -- Drop legacy or duplicate triggers
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_make_orders ON public.%I;', tbl);
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_mutations ON public.%I;', tbl);
            EXECUTE format('DROP TRIGGER IF EXISTS trg_fence_truncate ON public.%I;', tbl);

            -- Row-level trigger for INSERT, UPDATE, DELETE
            EXECUTE format('
                CREATE TRIGGER trg_fence_mutations
                    BEFORE INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW
                    EXECUTE FUNCTION public.check_single_writer_fence();
            ', tbl);

            -- Statement-level trigger for TRUNCATE
            EXECUTE format('
                CREATE TRIGGER trg_fence_truncate
                    BEFORE TRUNCATE ON public.%I
                    FOR EACH STATEMENT
                    EXECUTE FUNCTION public.check_single_writer_fence();
            ', tbl);
        END IF;
    END LOOP;
END $$;

-- 4. Directive 1: Revoke unauthorized TRUNCATE privileges
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, web_anon, authenticated, service_role, nas_authenticated, nas_replicator;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM PUBLIC, anon, web_anon, authenticated, service_role, nas_authenticated, nas_replicator;

-- 5. Directive 5: Authorized Forward Mirror Ingestion RPC
-- Provides an explicit, authenticated gateway function for TrueNAS mirror ingestion
CREATE OR REPLACE FUNCTION public.ingest_truenas_mirror_record(
    p_table TEXT,
    p_operation TEXT,
    p_payload JSONB,
    p_primary_key TEXT DEFAULT 'id'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_lease public.cluster_failover_leases%ROWTYPE;
    v_keys TEXT[];
    v_cols TEXT;
    v_vals TEXT;
    v_updates TEXT;
    v_sql TEXT;
    v_pk_val TEXT;
BEGIN
    -- Verify cluster lease: mirror ingestion is only valid when TrueNAS is authoritative primary
    SELECT * INTO v_lease 
    FROM public.cluster_failover_leases 
    WHERE id = 'active_lease'
    FOR SHARE;

    IF v_lease.active_primary IS DISTINCT FROM 'truenas' THEN
        RAISE EXCEPTION 'MIRROR_INGESTION_ERROR: Mirror ingestion rejected. Active primary is "%" (not "truenas").',
            COALESCE(v_lease.active_primary, 'UNKNOWN')
            USING ERRCODE = '55000';
    END IF;

    -- Set local mirror ingestion context to bypass single-writer fence for this committed record
    PERFORM set_config('lesoft.mirror_ingest', 'true', true);

    IF p_operation = 'delete' THEN
        v_pk_val := p_payload->>p_primary_key;
        IF v_pk_val IS NULL THEN
            RAISE EXCEPTION 'MIRROR_INGESTION_ERROR: Delete requires primary key value.';
        END IF;
        v_sql := format('DELETE FROM public.%I WHERE %I = %L', p_table, p_primary_key, v_pk_val);
        EXECUTE v_sql;
        RETURN jsonb_build_object('success', true, 'action', 'deleted', 'id', v_pk_val);
    END IF;

    -- Upsert payload
    SELECT array_agg(key) INTO v_keys FROM jsonb_each(p_payload);
    SELECT string_agg(quote_ident(k), ', ') INTO v_cols FROM unnest(v_keys) k;
    SELECT string_agg(format('%L', p_payload->>k), ', ') INTO v_vals FROM unnest(v_keys) k;
    SELECT string_agg(format('%I = EXCLUDED.%I', k, k), ', ') INTO v_updates 
    FROM unnest(v_keys) k 
    WHERE k != p_primary_key;

    IF v_updates IS NOT NULL AND v_updates != '' THEN
        v_sql := format('INSERT INTO public.%I (%s) VALUES (%s) ON CONFLICT (%I) DO UPDATE SET %s RETURNING %I::TEXT',
            p_table, v_cols, v_vals, p_primary_key, v_updates, p_primary_key);
    ELSE
        v_sql := format('INSERT INTO public.%I (%s) VALUES (%s) ON CONFLICT (%I) DO NOTHING RETURNING %I::TEXT',
            p_table, v_cols, v_vals, p_primary_key, p_primary_key);
    END IF;

    EXECUTE v_sql INTO v_pk_val;
    RETURN jsonb_build_object('success', true, 'action', 'upserted', 'id', v_pk_val);
END;
$$;

GRANT EXECUTE ON FUNCTION public.ingest_truenas_mirror_record(TEXT, TEXT, JSONB, TEXT) TO nas_replicator, service_role, postgres;

COMMIT;
