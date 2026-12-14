-- ============================================================================
-- LE-SOFT ERP PostgreSQL 16 Migration: 010_workstation_enrollment_and_device_tokens.sql
-- Purpose: Forward-only, idempotent device-bound workstation enrollment &
--          revocable refresh-token persistence for automatic zero-manual-JWT
--          desktop provisioning on TrueNAS.
--
-- Security Invariants:
--   1. Zero shared/universal workstation JWTs and zero weakening of web_anon or
--      nas_authenticated grants established by Migrations 007-009.
--   2. Enrollment table lives strictly in private schema le_portal_private and
--      is inaccessible to PUBLIC, web_anon, nas_authenticated, and le_erp_runtime.
--   3. Enrollment delegates staff credential verification strictly to the
--      existing public.erp_authenticate_operator(...) RPC (preserving bcrypt,
--      5-attempt auth_throttle lockouts, active-user & group checks, and audit log).
--   4. Supports per-device refresh token rotation with automatic replay-theft
--      revocation and superadmin-only revocation via erp_require_session_actor.
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS le_portal_private;

CREATE TABLE IF NOT EXISTS le_portal_private.workstation_enrollments (
    id BIGSERIAL PRIMARY KEY,
    installation_id TEXT NOT NULL UNIQUE,
    machine_id TEXT NOT NULL,
    device_public_key_pem TEXT NOT NULL,
    device_key_fingerprint TEXT NOT NULL,
    enrolled_by_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    enrolled_by_username TEXT NOT NULL,
    active_jti TEXT NOT NULL,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    previous_refresh_hash TEXT NULL,
    jwt_expires_at TIMESTAMPTZ NOT NULL,
    refresh_expires_at TIMESTAMPTZ NOT NULL,
    app_version TEXT NULL,
    platform TEXT NULL,
    last_ip TEXT NULL,
    enrolled_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_refreshed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    revoked_at TIMESTAMPTZ NULL,
    revoked_by TEXT NULL,
    revoked_reason TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_workstation_enrollments_machine_id
    ON le_portal_private.workstation_enrollments(machine_id);

CREATE INDEX IF NOT EXISTS idx_workstation_enrollments_active
    ON le_portal_private.workstation_enrollments(installation_id)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_workstation_enrollments_prev_hash
    ON le_portal_private.workstation_enrollments(previous_refresh_hash)
    WHERE previous_refresh_hash IS NOT NULL;

REVOKE ALL ON TABLE le_portal_private.workstation_enrollments FROM PUBLIC;
REVOKE ALL ON SEQUENCE le_portal_private.workstation_enrollments_id_seq FROM PUBLIC;

DO $$
DECLARE
    rname TEXT;
BEGIN
    FOREACH rname IN ARRAY ARRAY[
        'anon', 'web_anon', 'authenticated', 'service_role',
        'nas_authenticated', 'nas_connection_service', 'nas_replicator',
        'le_erp_runtime', 'le_erp_readonly'
    ] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('REVOKE ALL ON TABLE le_portal_private.workstation_enrollments FROM %I', rname);
            EXECUTE format('REVOKE ALL ON SEQUENCE le_portal_private.workstation_enrollments_id_seq FROM %I', rname);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_backup') THEN
        GRANT SELECT ON TABLE le_portal_private.workstation_enrollments TO le_erp_backup;
    END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 1. erp_enroll_workstation
--    Authenticates the staff operator via public.erp_authenticate_operator,
--    records or rotates the workstation enrollment, and writes an audit event.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_enroll_workstation(
    p_login TEXT,
    p_password TEXT,
    p_machine_id TEXT,
    p_installation_id TEXT,
    p_device_public_key_pem TEXT,
    p_jti TEXT,
    p_refresh_token_hash TEXT,
    p_jwt_expires_at TIMESTAMPTZ,
    p_refresh_expires_at TIMESTAMPTZ,
    p_device_type TEXT DEFAULT 'Desktop',
    p_app_version TEXT DEFAULT NULL,
    p_platform TEXT DEFAULT NULL,
    p_client_ip TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_machine_id TEXT := upper(btrim(coalesce(p_machine_id, '')));
    v_installation_id TEXT := btrim(coalesce(p_installation_id, ''));
    v_pubkey TEXT := btrim(coalesce(p_device_public_key_pem, ''));
    v_jti TEXT := btrim(coalesce(p_jti, ''));
    v_refresh_hash TEXT := lower(btrim(coalesce(p_refresh_token_hash, '')));
    v_auth JSONB;
    v_user_id INTEGER;
    v_username TEXT;
    v_role TEXT;
    v_existing le_portal_private.workstation_enrollments%ROWTYPE;
    v_fingerprint TEXT;
    v_enrollment_id BIGINT;
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF v_machine_id !~ '^LE-[A-Z0-9-]{4,60}$' THEN
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_MACHINE_ID',
            'message', 'Valid hardware machine ID is required for workstation enrollment.'
        );
    END IF;

    IF char_length(v_installation_id) < 5 OR char_length(v_installation_id) > 128 THEN
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_INSTALLATION_ID',
            'message', 'Valid installation ID is required for workstation enrollment.'
        );
    END IF;

    IF v_pubkey = '' OR position('BEGIN PUBLIC KEY' IN v_pubkey) = 0 OR position('PRIVATE KEY' IN v_pubkey) > 0 THEN
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_DEVICE_KEY',
            'message', 'Valid device public key is required for workstation enrollment.'
        );
    END IF;

    IF v_jti = '' OR v_refresh_hash !~ '^[0-9a-f]{64}$' THEN
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_ENROLLMENT_TOKEN',
            'message', 'Malformed enrollment token parameters.'
        );
    END IF;

    -- Delegate credential verification, bcrypt check, lockout throttling, and operator session issuance
    v_auth := public.erp_authenticate_operator(
        p_login,
        p_password,
        v_machine_id,
        coalesce(nullif(btrim(p_device_type), ''), 'Desktop'),
        p_client_ip
    );

    IF coalesce((v_auth->>'authenticated')::boolean, false) IS NOT TRUE THEN
        RETURN v_auth;
    END IF;

    v_user_id := (v_auth->'user'->>'id')::integer;
    v_username := coalesce(v_auth->'user'->>'username', btrim(coalesce(p_login, '')));
    v_role := lower(coalesce(v_auth->'user'->>'role', 'operator'));

    -- Check if this installation was explicitly revoked
    SELECT *
      INTO v_existing
      FROM le_portal_private.workstation_enrollments
     WHERE installation_id = v_installation_id
     LIMIT 1;

    IF FOUND AND v_existing.revoked_at IS NOT NULL THEN
        -- Only an active superadmin/admin can re-authorize an explicitly revoked workstation
        IF v_role NOT IN ('superadmin', 'admin') THEN
            RETURN jsonb_build_object(
                'authenticated', false,
                'error_code', 'WORKSTATION_REVOKED',
                'message', 'This workstation has been revoked by an administrator. Contact an administrator to re-authorize it.'
            );
        END IF;
    END IF;

    v_fingerprint := encode(extensions.digest(convert_to(v_pubkey, 'UTF8'), 'sha256'), 'hex');

    INSERT INTO le_portal_private.workstation_enrollments (
        installation_id,
        machine_id,
        device_public_key_pem,
        device_key_fingerprint,
        enrolled_by_user_id,
        enrolled_by_username,
        active_jti,
        refresh_token_hash,
        previous_refresh_hash,
        jwt_expires_at,
        refresh_expires_at,
        app_version,
        platform,
        last_ip,
        enrolled_at,
        last_refreshed_at,
        revoked_at,
        revoked_by,
        revoked_reason
    ) VALUES (
        v_installation_id,
        v_machine_id,
        v_pubkey,
        v_fingerprint,
        v_user_id,
        v_username,
        v_jti,
        v_refresh_hash,
        NULL,
        p_jwt_expires_at,
        p_refresh_expires_at,
        left(nullif(btrim(coalesce(p_app_version, '')), ''), 64),
        left(nullif(btrim(coalesce(p_platform, '')), ''), 64),
        left(nullif(btrim(coalesce(p_client_ip, '')), ''), 64),
        v_now,
        v_now,
        NULL,
        NULL,
        NULL
    )
    ON CONFLICT (installation_id) DO UPDATE SET
        machine_id = EXCLUDED.machine_id,
        device_public_key_pem = EXCLUDED.device_public_key_pem,
        device_key_fingerprint = EXCLUDED.device_key_fingerprint,
        enrolled_by_user_id = EXCLUDED.enrolled_by_user_id,
        enrolled_by_username = EXCLUDED.enrolled_by_username,
        active_jti = EXCLUDED.active_jti,
        refresh_token_hash = EXCLUDED.refresh_token_hash,
        previous_refresh_hash = NULL,
        jwt_expires_at = EXCLUDED.jwt_expires_at,
        refresh_expires_at = EXCLUDED.refresh_expires_at,
        app_version = EXCLUDED.app_version,
        platform = EXCLUDED.platform,
        last_ip = EXCLUDED.last_ip,
        last_refreshed_at = v_now,
        revoked_at = NULL,
        revoked_by = NULL,
        revoked_reason = NULL
    RETURNING id INTO v_enrollment_id;

    PERFORM le_portal_private.erp_write_audit_log(
        'Security',
        'WORKSTATION_ENROLLED',
        'workstation_enrollment',
        v_enrollment_id::text,
        format('Workstation %s (machine %s) enrolled by %s', v_installation_id, v_machine_id, v_username),
        v_username
    );

    RETURN v_auth || jsonb_build_object(
        'enrollment_id', v_enrollment_id,
        'workstation_enrolled', true
    );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. erp_lookup_workstation_enrollment
--    Returns non-secret device verification metadata for signature verification
--    prior to rotating a refresh token.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_lookup_workstation_enrollment(
    p_installation_id TEXT,
    p_machine_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_installation_id TEXT := btrim(coalesce(p_installation_id, ''));
    v_machine_id TEXT := upper(btrim(coalesce(p_machine_id, '')));
    v_row le_portal_private.workstation_enrollments%ROWTYPE;
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    SELECT *
      INTO v_row
      FROM le_portal_private.workstation_enrollments
     WHERE installation_id = v_installation_id
       AND machine_id = v_machine_id
     LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('found', false, 'error_code', 'WORKSTATION_NOT_ENROLLED');
    END IF;

    IF v_row.revoked_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'found', true,
            'active', false,
            'error_code', 'WORKSTATION_REVOKED',
            'revoked_reason', v_row.revoked_reason
        );
    END IF;

    IF v_row.refresh_expires_at <= v_now THEN
        RETURN jsonb_build_object(
            'found', true,
            'active', false,
            'error_code', 'REFRESH_EXPIRED'
        );
    END IF;

    RETURN jsonb_build_object(
        'found', true,
        'active', true,
        'enrollment_id', v_row.id,
        'device_public_key_pem', v_row.device_public_key_pem,
        'enrolled_by_user_id', v_row.enrolled_by_user_id
    );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. erp_refresh_workstation_enrollment
--    Atomically verifies and rotates the refresh token hash, detecting replay
--    of previously rotated tokens and revoking the enrollment on replay theft.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_refresh_workstation_enrollment(
    p_installation_id TEXT,
    p_machine_id TEXT,
    p_current_refresh_hash TEXT,
    p_next_jti TEXT,
    p_next_refresh_hash TEXT,
    p_next_jwt_expires_at TIMESTAMPTZ,
    p_next_refresh_expires_at TIMESTAMPTZ,
    p_client_ip TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_installation_id TEXT := btrim(coalesce(p_installation_id, ''));
    v_machine_id TEXT := upper(btrim(coalesce(p_machine_id, '')));
    v_cur_hash TEXT := lower(btrim(coalesce(p_current_refresh_hash, '')));
    v_next_hash TEXT := lower(btrim(coalesce(p_next_refresh_hash, '')));
    v_next_jti TEXT := btrim(coalesce(p_next_jti, ''));
    v_row le_portal_private.workstation_enrollments%ROWTYPE;
    v_user public.users%ROWTYPE;
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF v_cur_hash !~ '^[0-9a-f]{64}$' OR v_next_hash !~ '^[0-9a-f]{64}$' OR v_next_jti = '' THEN
        RETURN jsonb_build_object('refreshed', false, 'error_code', 'INVALID_REFRESH_TOKEN');
    END IF;

    SELECT *
      INTO v_row
      FROM le_portal_private.workstation_enrollments
     WHERE installation_id = v_installation_id
       AND machine_id = v_machine_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('refreshed', false, 'error_code', 'WORKSTATION_NOT_ENROLLED');
    END IF;

    IF v_row.revoked_at IS NOT NULL THEN
        RETURN jsonb_build_object('refreshed', false, 'error_code', 'WORKSTATION_REVOKED');
    END IF;

    -- Replay detection: if a previously rotated refresh token is presented again, revoke immediately!
    IF v_row.previous_refresh_hash IS NOT NULL AND v_row.previous_refresh_hash = v_cur_hash THEN
        UPDATE le_portal_private.workstation_enrollments
           SET revoked_at = v_now,
               revoked_by = 'system:replay-detector',
               revoked_reason = 'REFRESH_TOKEN_REPLAY_DETECTED'
         WHERE id = v_row.id;

        PERFORM le_portal_private.erp_write_audit_log(
            'Security',
            'WORKSTATION_REPLAY_REVOKED',
            'workstation_enrollment',
            v_row.id::text,
            format('Revoked workstation %s (%s) after rotated refresh token replay', v_installation_id, v_machine_id),
            'system'
        );

        RETURN jsonb_build_object(
            'refreshed', false,
            'error_code', 'WORKSTATION_REVOKED',
            'message', 'Workstation credential replay detected; workstation enrollment has been revoked.'
        );
    END IF;

    IF v_row.refresh_token_hash <> v_cur_hash THEN
        RETURN jsonb_build_object('refreshed', false, 'error_code', 'INVALID_REFRESH_TOKEN');
    END IF;

    IF v_row.refresh_expires_at <= v_now THEN
        RETURN jsonb_build_object('refreshed', false, 'error_code', 'REFRESH_EXPIRED');
    END IF;

    -- Ensure the enrolling account is still active and not force-logged out
    SELECT *
      INTO v_user
      FROM public.users
     WHERE id = v_row.enrolled_by_user_id
     LIMIT 1;

    IF NOT FOUND OR coalesce(v_user.is_active, 0) <> 1 OR coalesce(v_user.force_logout, false) IS TRUE THEN
        RETURN jsonb_build_object(
            'refreshed', false,
            'error_code', 'REAUTHENTICATION_REQUIRED',
            'message', 'Enrolling user status changed; operator sign-in required.'
        );
    END IF;

    UPDATE le_portal_private.workstation_enrollments
       SET previous_refresh_hash = refresh_token_hash,
           refresh_token_hash = v_next_hash,
           active_jti = v_next_jti,
           jwt_expires_at = p_next_jwt_expires_at,
           refresh_expires_at = p_next_refresh_expires_at,
           last_refreshed_at = v_now,
           last_ip = coalesce(left(nullif(btrim(coalesce(p_client_ip, '')), ''), 64), last_ip)
     WHERE id = v_row.id;

    RETURN jsonb_build_object(
        'refreshed', true,
        'enrollment_id', v_row.id,
        'machine_id', v_row.machine_id,
        'installation_id', v_row.installation_id
    );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. erp_revoke_workstation_enrollment
--    Superadmin/Admin-only RPC to revoke any enrolled workstation immediately.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_revoke_workstation_enrollment(
    p_session_token TEXT,
    p_installation_id TEXT,
    p_reason TEXT DEFAULT 'Revoked by administrator'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_installation_id TEXT := btrim(coalesce(p_installation_id, ''));
    v_updated_id BIGINT;
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF lower(coalesce(v_actor.role, '')) NOT IN ('superadmin', 'admin') THEN
        RAISE EXCEPTION 'FORBIDDEN: Administrator privileges required to revoke workstation enrollments.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE le_portal_private.workstation_enrollments
       SET revoked_at = v_now,
           revoked_by = v_actor.username,
           revoked_reason = left(coalesce(nullif(btrim(p_reason), ''), 'Revoked by administrator'), 256)
     WHERE installation_id = v_installation_id
     RETURNING id INTO v_updated_id;

    IF v_updated_id IS NULL THEN
        RETURN jsonb_build_object('revoked', false, 'error_code', 'WORKSTATION_NOT_FOUND');
    END IF;

    PERFORM le_portal_private.erp_write_audit_log(
        'Security',
        'WORKSTATION_REVOKED',
        'workstation_enrollment',
        v_updated_id::text,
        format('Revoked workstation %s: %s', v_installation_id, left(coalesce(p_reason, 'Revoked by administrator'), 200)),
        v_actor.username
    );

    RETURN jsonb_build_object('revoked', true, 'enrollment_id', v_updated_id, 'installation_id', v_installation_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Least-Privilege Function Grants
--    - erp_enroll_workstation / erp_lookup_workstation_enrollment /
--      erp_refresh_workstation_enrollment: ONLY nas_connection_service & le_erp_runtime
--      (NEVER web_anon, NEVER PUBLIC, NEVER nas_authenticated directly).
--    - erp_revoke_workstation_enrollment: nas_authenticated & le_erp_runtime
--      (protected by erp_require_session_actor superadmin/admin verification).
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.erp_enroll_workstation(text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.erp_lookup_workstation_enrollment(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.erp_refresh_workstation_enrollment(text, text, text, text, text, timestamptz, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.erp_revoke_workstation_enrollment(text, text, text) FROM PUBLIC;

DO $$
DECLARE
    rname TEXT;
BEGIN
    FOREACH rname IN ARRAY ARRAY['anon', 'web_anon', 'authenticated', 'service_role', 'nas_authenticated', 'nas_replicator', 'le_erp_readonly'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('REVOKE EXECUTE ON FUNCTION public.erp_enroll_workstation(text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text) FROM %I', rname);
            EXECUTE format('REVOKE EXECUTE ON FUNCTION public.erp_lookup_workstation_enrollment(text, text) FROM %I', rname);
            EXECUTE format('REVOKE EXECUTE ON FUNCTION public.erp_refresh_workstation_enrollment(text, text, text, text, text, timestamptz, timestamptz, text) FROM %I', rname);
        END IF;
    END LOOP;

    FOREACH rname IN ARRAY ARRAY['anon', 'web_anon', 'authenticated', 'service_role', 'nas_replicator', 'le_erp_readonly'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('REVOKE EXECUTE ON FUNCTION public.erp_revoke_workstation_enrollment(text, text, text) FROM %I', rname);
        END IF;
    END LOOP;

    FOREACH rname IN ARRAY ARRAY['nas_connection_service', 'le_erp_runtime'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.erp_enroll_workstation(text, text, text, text, text, text, text, timestamptz, timestamptz, text, text, text, text) TO %I', rname);
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.erp_lookup_workstation_enrollment(text, text) TO %I', rname);
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.erp_refresh_workstation_enrollment(text, text, text, text, text, timestamptz, timestamptz, text) TO %I', rname);
        END IF;
    END LOOP;

    FOREACH rname IN ARRAY ARRAY['nas_authenticated', 'le_erp_runtime'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = rname) THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION public.erp_revoke_workstation_enrollment(text, text, text) TO %I', rname);
        END IF;
    END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
