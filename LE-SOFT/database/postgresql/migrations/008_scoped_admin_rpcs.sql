-- LE-SOFT ERP PostgreSQL 16 Migration: 008_scoped_admin_rpcs.sql
-- Purpose: Forward-only, idempotent scoped server-side administrative RPCs replacing
--          all desktop Supabase service_role usage on TrueNAS PostgreSQL / PostgREST.
--
-- Design & Security Model:
--   1. Zero service_role / superuser secrets required on desktop workstations.
--   2. Electron main process authenticates a human staff member via
--      public.erp_authenticate_operator(...) and retains the volatile server session
--      token strictly inside main-process memory (never written to disk, never sent
--      to renderer).
--   3. All operator sessions are stored SHA-256 hashed in private schema table
--      le_portal_private.erp_operator_sessions (inaccessible to PostgREST roles).
--   4. Every administrative SECURITY DEFINER RPC enforces:
--        - Valid unexpired, unrevoked session token
--        - Active user + matching role snapshot + not force-logged-out
--        - Explicit role / permission / ownership checks server-side
--        - bcrypt verification & hashing inside pgcrypto (extensions schema)
--        - Transactional execution + public.system_audit_log trail
--        - Explicit REVOKE ALL FROM PUBLIC; GRANT EXECUTE ONLY to nas_authenticated & le_erp_runtime

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS le_portal_private;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS le_portal_private.auth_throttle (
    key_hash TEXT PRIMARY KEY,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    window_started_at TIMESTAMPTZ NULL,
    locked_until TIMESTAMPTZ NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS le_portal_private.erp_operator_sessions (
    id BIGSERIAL PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    role_snapshot TEXT NOT NULL,
    device_id TEXT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_erp_operator_sessions_user_active
    ON le_portal_private.erp_operator_sessions(user_id)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_erp_operator_sessions_expires
    ON le_portal_private.erp_operator_sessions(expires_at)
    WHERE revoked_at IS NULL;

REVOKE ALL ON TABLE le_portal_private.auth_throttle FROM PUBLIC;
REVOKE ALL ON TABLE le_portal_private.erp_operator_sessions FROM PUBLIC;
REVOKE ALL ON SEQUENCE le_portal_private.erp_operator_sessions_id_seq FROM PUBLIC;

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
            EXECUTE format('REVOKE ALL ON TABLE le_portal_private.erp_operator_sessions FROM %I', rname);
            EXECUTE format('REVOKE ALL ON TABLE le_portal_private.auth_throttle FROM %I', rname);
            EXECUTE format('REVOKE ALL ON SEQUENCE le_portal_private.erp_operator_sessions_id_seq FROM %I', rname);
        END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_backup') THEN
        GRANT SELECT ON TABLE le_portal_private.erp_operator_sessions TO le_erp_backup;
    END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- Private Helpers (NEVER granted to PostgREST callers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION le_portal_private.erp_verify_password_hash(
    p_plain text,
    p_stored_hash text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_plain text := coalesce(p_plain, '');
    v_hash text := coalesce(p_stored_hash, '');
    v_norm text;
BEGIN
    IF v_plain = '' OR v_hash = '' OR v_hash = 'managed_by_supabase_auth' THEN
        RETURN false;
    END IF;

    IF v_hash ~ '^\$2[aby]\$' THEN
        v_norm := CASE
            WHEN left(v_hash, 4) IN ('$2b$', '$2y$')
                THEN '$2a$' || substr(v_hash, 5)
            ELSE v_hash
        END;
        RETURN extensions.crypt(v_plain, v_norm) = v_norm;
    END IF;

    -- Timing-safe hash comparison for legacy non-bcrypt rows (never echoes stored hash)
    RETURN extensions.digest(convert_to(v_plain, 'UTF8'), 'sha256')
         = extensions.digest(convert_to(v_hash, 'UTF8'), 'sha256');
EXCEPTION WHEN OTHERS THEN
    RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION le_portal_private.erp_hash_password(p_plain text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_plain text := coalesce(p_plain, '');
BEGIN
    IF char_length(v_plain) < 4 OR char_length(v_plain) > 1024 THEN
        RAISE EXCEPTION 'Password must be between 4 and 1024 characters.'
            USING ERRCODE = '22023';
    END IF;
    RETURN extensions.crypt(v_plain, extensions.gen_salt('bf', 10));
END;
$$;

DROP FUNCTION IF EXISTS le_portal_private.erp_require_session_actor(text);
CREATE OR REPLACE FUNCTION le_portal_private.erp_require_session_actor(
    p_session_token text
)
RETURNS TABLE (
    id integer,
    username text,
    role text,
    password_hash text,
    permissions jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_token text := btrim(coalesce(p_session_token, ''));
    v_token_hash text;
    v_sess le_portal_private.erp_operator_sessions%ROWTYPE;
    v_user public.users%ROWTYPE;
    v_perms jsonb := '{}'::jsonb;
    v_now timestamptz := clock_timestamp();
    v_group_active boolean := true;
BEGIN
    IF char_length(v_token) < 32 THEN
        RAISE EXCEPTION 'UNAUTHORIZED_SESSION: Missing or malformed operator session token.'
            USING ERRCODE = '42501';
    END IF;

    v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

    SELECT s.*
      INTO v_sess
      FROM le_portal_private.erp_operator_sessions AS s
     WHERE s.token_hash = v_token_hash
     LIMIT 1;

    IF NOT FOUND
       OR v_sess.revoked_at IS NOT NULL
       OR v_sess.expires_at <= v_now THEN
        RAISE EXCEPTION 'UNAUTHORIZED_SESSION: Invalid, expired, or revoked operator session.'
            USING ERRCODE = '42501';
    END IF;

    SELECT u.*
      INTO v_user
      FROM public.users AS u
     WHERE u.id = v_sess.user_id
     LIMIT 1;

    IF NOT FOUND
       OR coalesce(v_user.is_active, 0) <> 1
       OR coalesce(v_user.force_logout, false) IS TRUE
       OR lower(coalesce(v_user.role, '')) <> lower(v_sess.role_snapshot) THEN
        UPDATE le_portal_private.erp_operator_sessions
           SET revoked_at = v_now
         WHERE le_portal_private.erp_operator_sessions.id = v_sess.id
           AND revoked_at IS NULL;

        RAISE EXCEPTION 'UNAUTHORIZED_SESSION: Operator account inactive, role changed, or force-logged out.'
            USING ERRCODE = '42501';
    END IF;

    IF v_user.group_id IS NOT NULL THEN
        SELECT coalesce(g.is_active, true), coalesce(g.permissions, '{}'::jsonb)
          INTO v_group_active, v_perms
          FROM public.user_groups AS g
         WHERE g.id = v_user.group_id
         LIMIT 1;

        IF FOUND AND v_group_active IS FALSE THEN
            RAISE EXCEPTION 'UNAUTHORIZED_SESSION: Assigned user group is inactive.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    v_perms := coalesce(v_perms, '{}'::jsonb);

    UPDATE le_portal_private.erp_operator_sessions
       SET last_seen_at = v_now
     WHERE le_portal_private.erp_operator_sessions.id = v_sess.id;

    RETURN QUERY SELECT v_user.id, v_user.username, v_user.role, v_user.password_hash, v_perms;
END;
$$;

CREATE OR REPLACE FUNCTION le_portal_private.erp_write_audit_log(
    p_module text,
    p_action text,
    p_entity_type text,
    p_entity_id text,
    p_description text,
    p_performed_by text,
    p_old_value text DEFAULT NULL,
    p_new_value text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    INSERT INTO public.system_audit_log (
        module, action, entity_type, entity_id, description,
        old_value, new_value, performed_by, performed_at
    ) VALUES (
        p_module, p_action, p_entity_type, p_entity_id, p_description,
        p_old_value, p_new_value, p_performed_by, clock_timestamp()
    );
END;
$$;

REVOKE ALL ON FUNCTION le_portal_private.erp_verify_password_hash(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION le_portal_private.erp_hash_password(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION le_portal_private.erp_require_session_actor(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION le_portal_private.erp_write_audit_log(text, text, text, text, text, text, text, text) FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 1. Operator Authentication & Session Lifecycle RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_authenticate_operator(
    p_login text,
    p_password text,
    p_device_id text DEFAULT NULL,
    p_device_type text DEFAULT 'Desktop',
    p_client_ip text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_login text := lower(btrim(coalesce(p_login, '')));
    v_password text := coalesce(p_password, '');
    v_raw_ip text := nullif(btrim(coalesce(p_client_ip, '')), '');
    v_device text := nullif(btrim(coalesce(p_device_id, '')), '');
    v_login_key text;
    v_client_key text;
    v_device_login_key text;
    v_keys text[];
    v_key text;
    v_now timestamptz := clock_timestamp();
    v_user public.users%ROWTYPE;
    v_group jsonb := '{}'::jsonb;
    v_group_active boolean := true;
    v_password_ok boolean := false;
    v_session_token text;
    v_token_hash text;
    v_expires_at timestamptz := v_now + interval '12 hours';
BEGIN
    IF v_login = '' OR v_password = '' OR char_length(v_login) > 254 OR char_length(v_password) > 1024 THEN
        PERFORM set_config('response.status', '403', true);
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_CREDENTIALS',
            'message', 'Username and password are required.'
        );
    END IF;

    v_login_key := encode(extensions.digest(convert_to('erp_login:' || v_login, 'UTF8'), 'sha256'), 'hex');
    v_keys := ARRAY[v_login_key];

    -- Apply per-IP throttling only for explicit network IPs; never share a global 'desktop' bucket across workstations
    IF v_raw_ip IS NOT NULL AND lower(v_raw_ip) NOT IN ('desktop', 'unknown', 'local', 'localhost') THEN
        v_client_key := encode(extensions.digest(convert_to('erp_client:' || left(v_raw_ip, 128), 'UTF8'), 'sha256'), 'hex');
        v_keys := array_append(v_keys, v_client_key);
    ELSIF v_device IS NOT NULL THEN
        v_device_login_key := encode(extensions.digest(convert_to('erp_dev_login:' || left(v_device, 128) || ':' || v_login, 'UTF8'), 'sha256'), 'hex');
        v_keys := array_append(v_keys, v_device_login_key);
    END IF;

    IF EXISTS (
        SELECT 1
          FROM le_portal_private.auth_throttle AS t
         WHERE t.key_hash = ANY(v_keys)
           AND t.locked_until > v_now
    ) THEN
        PERFORM set_config('response.status', '403', true);
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'AUTH_RATE_LIMITED',
            'message', 'Too many failed login attempts. Try again in 15 minutes.'
        );
    END IF;

    SELECT u.*
      INTO v_user
      FROM public.users AS u
     WHERE lower(u.username) = v_login
        OR lower(coalesce(u.email, '')) = v_login
     ORDER BY (lower(u.username) = v_login) DESC, u.id ASC
     LIMIT 1;

    IF FOUND AND coalesce(v_user.is_active, 0) = 1 THEN
        IF v_user.group_id IS NOT NULL THEN
            SELECT coalesce(g.is_active, true),
                   jsonb_build_object(
                       'id', g.id,
                       'name', g.name,
                       'permissions', coalesce(g.permissions, '{}'::jsonb),
                       'is_active', coalesce(g.is_active, true)
                   )
              INTO v_group_active, v_group
              FROM public.user_groups AS g
             WHERE g.id = v_user.group_id
             LIMIT 1;
        END IF;

        IF v_group_active IS TRUE THEN
            v_password_ok := le_portal_private.erp_verify_password_hash(v_password, v_user.password_hash);
        END IF;
    END IF;

    IF NOT v_password_ok THEN
        FOREACH v_key IN ARRAY v_keys LOOP
            INSERT INTO le_portal_private.auth_throttle AS t (
                key_hash, failed_attempts, window_started_at, locked_until, updated_at
            ) VALUES (
                v_key, 1, v_now, NULL, v_now
            )
            ON CONFLICT (key_hash) DO UPDATE SET
                failed_attempts = CASE
                    WHEN t.window_started_at IS NULL OR t.window_started_at < v_now - interval '15 minutes' THEN 1
                    ELSE t.failed_attempts + 1
                END,
                window_started_at = CASE
                    WHEN t.window_started_at IS NULL OR t.window_started_at < v_now - interval '15 minutes' THEN v_now
                    ELSE t.window_started_at
                END,
                locked_until = CASE
                    WHEN (CASE
                        WHEN t.window_started_at IS NULL OR t.window_started_at < v_now - interval '15 minutes' THEN 1
                        ELSE t.failed_attempts + 1
                    END) >= 5 THEN v_now + interval '15 minutes'
                    ELSE NULL
                END,
                updated_at = v_now;
        END LOOP;

        PERFORM set_config('response.status', '403', true);
        RETURN jsonb_build_object(
            'authenticated', false,
            'error_code', 'INVALID_CREDENTIALS',
            'message', 'Invalid username or password.'
        );
    END IF;

    DELETE FROM le_portal_private.auth_throttle WHERE key_hash = ANY(v_keys);

    -- Bounded hygiene purge on expired sessions
    WITH stale AS (
        SELECT id FROM le_portal_private.erp_operator_sessions
         WHERE expires_at < v_now - interval '1 day'
            OR (revoked_at IS NOT NULL AND revoked_at < v_now - interval '7 days')
         LIMIT 250
    )
    DELETE FROM le_portal_private.erp_operator_sessions s USING stale WHERE s.id = stale.id;

    v_session_token := encode(extensions.gen_random_bytes(32), 'hex');
    v_token_hash := encode(extensions.digest(convert_to(v_session_token, 'UTF8'), 'sha256'), 'hex');

    INSERT INTO le_portal_private.erp_operator_sessions (
        token_hash, user_id, username, role_snapshot, device_id, created_at, last_seen_at, expires_at
    ) VALUES (
        v_token_hash,
        v_user.id,
        v_user.username,
        lower(coalesce(v_user.role, 'operator')),
        left(nullif(btrim(coalesce(p_device_id, '')), ''), 128),
        v_now,
        v_now,
        v_expires_at
    );

    UPDATE public.users
       SET is_online = true,
           force_logout = false,
           device_type = left(coalesce(nullif(btrim(p_device_type), ''), 'Desktop'), 50),
           last_active_at = v_now
     WHERE id = v_user.id;

    PERFORM le_portal_private.erp_write_audit_log(
        'auth', 'OPERATOR_LOGIN', 'users', v_user.id::text,
        format('Operator %s signed in (%s)', v_user.username, left(coalesce(p_device_type, 'Desktop'), 50)),
        v_user.username
    );

    RETURN jsonb_build_object(
        'authenticated', true,
        'session_token', v_session_token,
        'expires_at', v_expires_at,
        'user', jsonb_build_object(
            'id', v_user.id,
            'username', v_user.username,
            'full_name', v_user.full_name,
            'role', v_user.role,
            'is_active', v_user.is_active,
            'group_id', v_user.group_id,
            'email', v_user.email,
            'phone', v_user.phone,
            'auth_id', v_user.auth_id,
            'user_groups', coalesce(v_group, '{}'::jsonb)
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_revoke_operator_session(p_session_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_token text := btrim(coalesce(p_session_token, ''));
    v_token_hash text;
    v_user_id integer;
    v_now timestamptz := clock_timestamp();
BEGIN
    IF char_length(v_token) < 32 THEN
        RETURN false;
    END IF;

    v_token_hash := encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');

    UPDATE le_portal_private.erp_operator_sessions
       SET revoked_at = v_now
     WHERE token_hash = v_token_hash
       AND revoked_at IS NULL
    RETURNING user_id INTO v_user_id;

    IF v_user_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
          FROM le_portal_private.erp_operator_sessions
         WHERE user_id = v_user_id
           AND revoked_at IS NULL
           AND expires_at > v_now
    ) THEN
        UPDATE public.users
           SET is_online = false,
               last_active_at = v_now
         WHERE id = v_user_id;
    END IF;

    RETURN v_user_id IS NOT NULL;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Admin Password Verification & User Password Changes (with Rate Limiting)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION le_portal_private.erp_is_throttle_locked(
    p_scope text,
    p_subject text,
    p_now timestamptz DEFAULT clock_timestamp()
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_key text := encode(extensions.digest(convert_to(p_scope || ':' || coalesce(p_subject, ''), 'UTF8'), 'sha256'), 'hex');
BEGIN
    RETURN EXISTS (
        SELECT 1
          FROM le_portal_private.auth_throttle AS t
         WHERE t.key_hash = v_key
           AND t.locked_until > p_now
    );
END;
$$;

CREATE OR REPLACE FUNCTION le_portal_private.erp_record_throttle_failure(
    p_scope text,
    p_subject text,
    p_now timestamptz DEFAULT clock_timestamp()
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_key text := encode(extensions.digest(convert_to(p_scope || ':' || coalesce(p_subject, ''), 'UTF8'), 'sha256'), 'hex');
    v_locked timestamptz;
BEGIN
    INSERT INTO le_portal_private.auth_throttle AS t (
        key_hash, failed_attempts, window_started_at, locked_until, updated_at
    ) VALUES (
        v_key, 1, p_now, NULL, p_now
    )
    ON CONFLICT (key_hash) DO UPDATE SET
        failed_attempts = CASE
            WHEN t.window_started_at IS NULL OR t.window_started_at < p_now - interval '15 minutes' THEN 1
            ELSE t.failed_attempts + 1
        END,
        window_started_at = CASE
            WHEN t.window_started_at IS NULL OR t.window_started_at < p_now - interval '15 minutes' THEN p_now
            ELSE t.window_started_at
        END,
        locked_until = CASE
            WHEN (CASE
                WHEN t.window_started_at IS NULL OR t.window_started_at < p_now - interval '15 minutes' THEN 1
                ELSE t.failed_attempts + 1
            END) >= 5 THEN p_now + interval '15 minutes'
            ELSE NULL
        END,
        updated_at = p_now
    RETURNING locked_until INTO v_locked;

    RETURN v_locked IS NOT NULL AND v_locked > p_now;
END;
$$;

CREATE OR REPLACE FUNCTION le_portal_private.erp_clear_throttle(
    p_scope text,
    p_subject text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_key text := encode(extensions.digest(convert_to(p_scope || ':' || coalesce(p_subject, ''), 'UTF8'), 'sha256'), 'hex');
BEGIN
    DELETE FROM le_portal_private.auth_throttle WHERE key_hash = v_key;
END;
$$;

REVOKE ALL ON FUNCTION le_portal_private.erp_is_throttle_locked(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION le_portal_private.erp_record_throttle_failure(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION le_portal_private.erp_clear_throttle(text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.erp_verify_admin_password(
    p_session_token text,
    p_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_now timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    IF lower(coalesce(v_actor.role, '')) NOT IN ('admin', 'superadmin') THEN
        RAISE EXCEPTION 'Unauthorized: Admin or Superadmin role required.'
            USING ERRCODE = '42501';
    END IF;

    IF le_portal_private.erp_is_throttle_locked('erp_pw_verify', v_actor.id::text, v_now) THEN
        RAISE EXCEPTION 'AUTH_RATE_LIMITED: Too many failed password verification attempts. Try again in 15 minutes.'
            USING ERRCODE = '42501';
    END IF;

    IF coalesce(p_password, '') = ''
       OR NOT le_portal_private.erp_verify_password_hash(p_password, v_actor.password_hash) THEN
        PERFORM le_portal_private.erp_record_throttle_failure('erp_pw_verify', v_actor.id::text, v_now);
        RETURN false;
    END IF;

    PERFORM le_portal_private.erp_clear_throttle('erp_pw_verify', v_actor.id::text);
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_change_user_password(
    p_session_token text,
    p_target_user_id integer,
    p_current_password text,
    p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_target public.users%ROWTYPE;
    v_actor_role text;
    v_target_role text;
    v_new_hash text;
    v_curr_token_hash text;
    v_now timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'Target user ID is required.' USING ERRCODE = '22023';
    END IF;

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));

    IF v_actor.id <> p_target_user_id AND v_actor_role NOT IN ('admin', 'superadmin') THEN
        RAISE EXCEPTION 'Unauthorized: Cannot change another user''s password.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_target_user_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found.' USING ERRCODE = 'P0002';
    END IF;

    v_target_role := lower(coalesce(v_target.role, 'operator'));
    IF v_target.id <> v_actor.id AND v_target_role = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can modify a Super Admin password.'
            USING ERRCODE = '42501';
    END IF;

    IF v_actor.id = p_target_user_id OR nullif(coalesce(p_current_password, ''), '') IS NOT NULL THEN
        IF le_portal_private.erp_is_throttle_locked('erp_pw_change', v_actor.id::text || ':' || v_target.id::text, v_now) THEN
            PERFORM set_config('response.status', '403', true);
            RETURN jsonb_build_object(
                'success', false,
                'error_code', 'AUTH_RATE_LIMITED',
                'message', 'Too many failed password attempts. Try again in 15 minutes.'
            );
        END IF;

        IF NOT le_portal_private.erp_verify_password_hash(coalesce(p_current_password, ''), v_target.password_hash) THEN
            PERFORM le_portal_private.erp_record_throttle_failure('erp_pw_change', v_actor.id::text || ':' || v_target.id::text, v_now);
            PERFORM set_config('response.status', '403', true);
            RETURN jsonb_build_object(
                'success', false,
                'error_code', 'INVALID_PASSWORD',
                'message', 'Current password is incorrect.'
            );
        END IF;

        PERFORM le_portal_private.erp_clear_throttle('erp_pw_change', v_actor.id::text || ':' || v_target.id::text);
    END IF;

    v_new_hash := le_portal_private.erp_hash_password(p_new_password);
    v_curr_token_hash := encode(extensions.digest(convert_to(btrim(coalesce(p_session_token, '')), 'UTF8'), 'sha256'), 'hex');

    UPDATE public.users
       SET password_hash = v_new_hash,
           last_active_at = v_now
     WHERE id = v_target.id;

    -- Revoke prior sessions after password change (keep only caller's current token if self-service)
    UPDATE le_portal_private.erp_operator_sessions
       SET revoked_at = v_now
     WHERE user_id = v_target.id
       AND revoked_at IS NULL
       AND token_hash <> v_curr_token_hash;

    PERFORM le_portal_private.erp_write_audit_log(
        'users', 'CHANGE_PASSWORD', 'users', v_target.id::text,
        format('Password updated for %s by %s', v_target.username, v_actor.username),
        v_actor.username
    );

    RETURN jsonb_build_object('success', true, 'id', v_target.id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Scoped User CRUD RPCs (No desktop service_role needed)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_create_user(
    p_session_token text,
    p_username text,
    p_password text,
    p_full_name text DEFAULT NULL,
    p_role text DEFAULT 'operator',
    p_group_id integer DEFAULT NULL,
    p_email text DEFAULT NULL,
    p_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_username text := btrim(coalesce(p_username, ''));
    v_role text := lower(coalesce(nullif(btrim(p_role), ''), 'operator'));
    v_email text := nullif(btrim(coalesce(p_email, '')), '');
    v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
    v_full_name text := coalesce(nullif(btrim(coalesce(p_full_name, '')), ''), v_username);
    v_hash text;
    v_grp public.user_groups%ROWTYPE;
    v_grp_perms jsonb := '{}'::jsonb;
    v_created public.users%ROWTYPE;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin')
       AND coalesce((v_perms->>'can_create_user')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: You do not have permission to create users.'
            USING ERRCODE = '42501';
    END IF;

    IF v_username = '' OR char_length(v_username) > 100 THEN
        RAISE EXCEPTION 'Username is required.' USING ERRCODE = '22023';
    END IF;

    IF v_role = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can assign the Super Admin role.'
            USING ERRCODE = '42501';
    END IF;

    IF v_role IN ('admin', 'superadmin') AND v_actor_role NOT IN ('admin', 'superadmin') THEN
        RAISE EXCEPTION 'Unauthorized: Only Administrators can assign administrative roles.'
            USING ERRCODE = '42501';
    END IF;

    IF p_group_id IS NOT NULL THEN
        SELECT * INTO v_grp FROM public.user_groups WHERE id = p_group_id LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid group_id.' USING ERRCODE = '22023';
        END IF;
        v_grp_perms := coalesce(v_grp.permissions, '{}'::jsonb);
        IF lower(btrim(coalesce(v_grp.name, ''))) = 'super admin' AND v_actor_role <> 'superadmin' THEN
            RAISE EXCEPTION 'Unauthorized: Only Super Administrators can assign the Super Admin user group.'
                USING ERRCODE = '42501';
        END IF;
        IF v_actor_role NOT IN ('admin', 'superadmin') AND (
            lower(btrim(coalesce(v_grp.name, ''))) IN ('super admin', 'admin', 'administrator')
            OR coalesce((v_grp_perms->>'can_edit_groups')::boolean, false)
            OR coalesce((v_grp_perms->>'can_create_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_delete_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_edit_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_clear_database')::boolean, false)
        ) THEN
            RAISE EXCEPTION 'Unauthorized: Non-administrators cannot assign privileged administrative groups.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    v_hash := le_portal_private.erp_hash_password(p_password);

    INSERT INTO public.users (
        username, password_hash, full_name, role, group_id, email, phone, is_active, created_at
    ) VALUES (
        v_username, v_hash, v_full_name, v_role, p_group_id, v_email, v_phone, 1, clock_timestamp()
    )
    RETURNING * INTO v_created;

    PERFORM le_portal_private.erp_write_audit_log(
        'users', 'CREATE_USER', 'users', v_created.id::text,
        format('Created user %s (role=%s)', v_created.username, v_created.role),
        v_actor.username,
        NULL,
        jsonb_build_object('id', v_created.id, 'username', v_created.username, 'role', v_created.role, 'group_id', v_created.group_id)::text
    );

    RETURN jsonb_build_object(
        'success', true,
        'id', v_created.id,
        'user', jsonb_build_object(
            'id', v_created.id,
            'username', v_created.username,
            'full_name', v_created.full_name,
            'role', v_created.role,
            'group_id', v_created.group_id,
            'email', v_created.email,
            'phone', v_created.phone,
            'is_active', v_created.is_active
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_update_user(
    p_session_token text,
    p_user_id integer,
    p_full_name text DEFAULT NULL,
    p_role text DEFAULT NULL,
    p_group_id integer DEFAULT NULL,
    p_clear_group_id boolean DEFAULT false,
    p_email text DEFAULT NULL,
    p_phone text DEFAULT NULL,
    p_is_active integer DEFAULT NULL,
    p_new_password text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_target public.users%ROWTYPE;
    v_actor_role text;
    v_target_role text;
    v_next_role text;
    v_next_hash text;
    v_curr_token_hash text;
    v_grp public.user_groups%ROWTYPE;
    v_grp_perms jsonb := '{}'::jsonb;
    v_updated public.users%ROWTYPE;
    v_is_self_display_only boolean := false;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    v_is_self_display_only := (
        v_actor.id = p_user_id
        AND p_role IS NULL
        AND p_group_id IS NULL
        AND NOT coalesce(p_clear_group_id, false)
        AND p_email IS NULL
        AND p_phone IS NULL
        AND p_is_active IS NULL
        AND p_new_password IS NULL
        AND nullif(btrim(coalesce(p_full_name, '')), '') IS NOT NULL
    );
    IF v_actor_role NOT IN ('superadmin', 'admin')
       AND NOT v_is_self_display_only
       AND coalesce((v_perms->>'can_edit_user')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: You do not have permission to update users.'
            USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'User ID is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_user_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found.' USING ERRCODE = 'P0002';
    END IF;

    v_target_role := lower(coalesce(v_target.role, 'operator'));
    IF v_target_role = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can modify a Super Admin account.'
            USING ERRCODE = '42501';
    END IF;
    IF v_target.id <> v_actor.id AND v_target_role = 'admin' AND v_actor_role NOT IN ('admin', 'superadmin') THEN
        RAISE EXCEPTION 'Unauthorized: Only Administrators can modify an Admin account.'
            USING ERRCODE = '42501';
    END IF;

    v_next_role := lower(coalesce(nullif(btrim(coalesce(p_role, '')), ''), v_target.role, 'operator'));
    IF v_next_role = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can assign the Super Admin role.'
            USING ERRCODE = '42501';
    END IF;
    IF v_next_role IN ('admin', 'superadmin') AND v_actor_role NOT IN ('admin', 'superadmin') THEN
        RAISE EXCEPTION 'Unauthorized: Only Administrators can assign administrative roles.'
            USING ERRCODE = '42501';
    END IF;

    IF coalesce(p_is_active, v_target.is_active) = 0 AND v_target.id = v_actor.id THEN
        RAISE EXCEPTION 'Cannot deactivate your own active user account.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT p_clear_group_id AND p_group_id IS NOT NULL THEN
        SELECT * INTO v_grp FROM public.user_groups WHERE id = p_group_id LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Invalid group_id.' USING ERRCODE = '22023';
        END IF;
        v_grp_perms := coalesce(v_grp.permissions, '{}'::jsonb);
        IF lower(btrim(coalesce(v_grp.name, ''))) = 'super admin' AND v_actor_role <> 'superadmin' THEN
            RAISE EXCEPTION 'Unauthorized: Only Super Administrators can assign the Super Admin user group.'
                USING ERRCODE = '42501';
        END IF;
        IF v_actor_role NOT IN ('admin', 'superadmin') AND (
            lower(btrim(coalesce(v_grp.name, ''))) IN ('super admin', 'admin', 'administrator')
            OR coalesce((v_grp_perms->>'can_edit_groups')::boolean, false)
            OR coalesce((v_grp_perms->>'can_create_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_delete_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_edit_user')::boolean, false)
            OR coalesce((v_grp_perms->>'can_clear_database')::boolean, false)
        ) THEN
            RAISE EXCEPTION 'Unauthorized: Non-administrators cannot assign privileged administrative groups.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    IF nullif(coalesce(p_new_password, ''), '') IS NOT NULL THEN
        v_next_hash := le_portal_private.erp_hash_password(p_new_password);
    ELSE
        v_next_hash := v_target.password_hash;
    END IF;

    UPDATE public.users
       SET full_name = coalesce(nullif(btrim(coalesce(p_full_name, '')), ''), full_name),
           role = v_next_role,
           group_id = CASE WHEN p_clear_group_id THEN NULL WHEN p_group_id IS NOT NULL THEN p_group_id ELSE group_id END,
           email = CASE WHEN p_email IS NULL THEN email ELSE nullif(btrim(p_email), '') END,
           phone = CASE WHEN p_phone IS NULL THEN phone ELSE nullif(btrim(p_phone), '') END,
           is_active = CASE WHEN p_is_active IS NULL THEN is_active WHEN p_is_active IN (0, 1) THEN p_is_active ELSE is_active END,
           password_hash = v_next_hash,
           last_active_at = clock_timestamp()
     WHERE id = v_target.id
    RETURNING * INTO v_updated;

    v_curr_token_hash := encode(extensions.digest(convert_to(btrim(coalesce(p_session_token, '')), 'UTF8'), 'sha256'), 'hex');

    -- Revoke active operator sessions if user was deactivated, had role altered, or had password changed
    IF coalesce(v_updated.is_active, 0) <> 1 OR lower(coalesce(v_updated.role, '')) <> v_target_role THEN
        UPDATE le_portal_private.erp_operator_sessions
           SET revoked_at = clock_timestamp()
         WHERE user_id = v_updated.id AND revoked_at IS NULL;
    ELSIF coalesce(v_next_hash, '') <> coalesce(v_target.password_hash, '') THEN
        UPDATE le_portal_private.erp_operator_sessions
           SET revoked_at = clock_timestamp()
         WHERE user_id = v_updated.id
           AND revoked_at IS NULL
           AND token_hash <> v_curr_token_hash;
    END IF;

    PERFORM le_portal_private.erp_write_audit_log(
        'users', 'UPDATE_USER', 'users', v_updated.id::text,
        format('Updated user %s (role=%s, active=%s)', v_updated.username, v_updated.role, v_updated.is_active),
        v_actor.username,
        jsonb_build_object('role', v_target.role, 'group_id', v_target.group_id, 'is_active', v_target.is_active)::text,
        jsonb_build_object('role', v_updated.role, 'group_id', v_updated.group_id, 'is_active', v_updated.is_active)::text
    );

    RETURN jsonb_build_object(
        'success', true,
        'id', v_updated.id,
        'user', jsonb_build_object(
            'id', v_updated.id,
            'username', v_updated.username,
            'full_name', v_updated.full_name,
            'role', v_updated.role,
            'group_id', v_updated.group_id,
            'email', v_updated.email,
            'phone', v_updated.phone,
            'is_active', v_updated.is_active
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_delete_user(
    p_session_token text,
    p_target_user_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_target public.users%ROWTYPE;
    v_actor_role text;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin') THEN
        RAISE EXCEPTION 'Unauthorized: Only administrators can delete users.'
            USING ERRCODE = '42501';
    END IF;

    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'User ID is required.' USING ERRCODE = '22023';
    END IF;

    IF p_target_user_id = v_actor.id THEN
        RAISE EXCEPTION 'Cannot delete your own active user account.'
            USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_target_user_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found.' USING ERRCODE = 'P0002';
    END IF;

    IF lower(coalesce(v_target.role, '')) = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can delete a Super Admin account.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE le_portal_private.erp_operator_sessions
       SET revoked_at = clock_timestamp()
     WHERE user_id = v_target.id AND revoked_at IS NULL;

    -- Safely unlink or clean optional child references inside the ACID transaction
    IF to_regclass('public.notifications') IS NOT NULL THEN
        BEGIN
            UPDATE public.notifications SET sender_id = NULL WHERE sender_id = v_target.id;
            UPDATE public.notifications SET recipient_id = NULL WHERE recipient_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.permission_levels') IS NOT NULL THEN
        BEGIN
            UPDATE public.permission_levels SET approver_user_id = NULL WHERE approver_user_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.app_license') IS NOT NULL THEN
        BEGIN
            UPDATE public.app_license SET bound_user_id = NULL WHERE bound_user_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.make_orders') IS NOT NULL THEN
        BEGIN
            UPDATE public.make_orders SET salesman_id = NULL WHERE salesman_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.crm_tracking') IS NOT NULL THEN
        BEGIN
            UPDATE public.crm_tracking SET user_id = NULL WHERE user_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.crm_customers') IS NOT NULL THEN
        BEGIN
            UPDATE public.crm_customers SET user_id = NULL WHERE user_id = v_target.id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.system_emails') IS NOT NULL THEN
        BEGIN
            UPDATE public.system_emails SET receiver_id = NULL WHERE receiver_id = v_target.id;
            UPDATE public.system_emails SET sender_id = NULL WHERE sender_id = v_target.id;
        EXCEPTION
            WHEN undefined_column THEN NULL;
            WHEN not_null_violation THEN
                DELETE FROM public.system_emails WHERE sender_id = v_target.id;
        END;
    END IF;
    IF to_regclass('public.internal_messages') IS NOT NULL THEN
        BEGIN
            UPDATE public.internal_messages SET receiver_id = NULL WHERE receiver_id = v_target.id;
            UPDATE public.internal_messages SET sender_id = NULL WHERE sender_id = v_target.id;
        EXCEPTION
            WHEN undefined_column THEN NULL;
            WHEN not_null_violation THEN
                DELETE FROM public.internal_messages WHERE sender_id = v_target.id;
        END;
    END IF;

    DELETE FROM public.users WHERE id = v_target.id;

    PERFORM le_portal_private.erp_write_audit_log(
        'users', 'DELETE_USER', 'users', v_target.id::text,
        format('Deleted user %s (role=%s)', v_target.username, v_target.role),
        v_actor.username,
        jsonb_build_object('id', v_target.id, 'username', v_target.username, 'role', v_target.role)::text,
        NULL
    );

    RETURN jsonb_build_object('success', true, 'id', v_target.id, 'deleted_username', v_target.username);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Scoped User Group CRUD RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_create_user_group(
    p_session_token text,
    p_name text,
    p_description text DEFAULT '',
    p_permissions jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_name text := btrim(coalesce(p_name, ''));
    v_created public.user_groups%ROWTYPE;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin')
       AND coalesce((v_perms->>'can_edit_groups')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: You do not have permission to create user groups.'
            USING ERRCODE = '42501';
    END IF;

    IF v_name = '' OR char_length(v_name) > 100 THEN
        RAISE EXCEPTION 'Group name is required.' USING ERRCODE = '22023';
    END IF;

    IF lower(v_name) = 'super admin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can create the Super Admin group.'
            USING ERRCODE = '42501';
    END IF;

    IF v_actor_role NOT IN ('admin', 'superadmin') AND (
        lower(v_name) IN ('super admin', 'admin', 'administrator')
        OR coalesce((coalesce(p_permissions, '{}'::jsonb)->>'can_edit_groups')::boolean, false)
        OR coalesce((coalesce(p_permissions, '{}'::jsonb)->>'can_create_user')::boolean, false)
        OR coalesce((coalesce(p_permissions, '{}'::jsonb)->>'can_delete_user')::boolean, false)
        OR coalesce((coalesce(p_permissions, '{}'::jsonb)->>'can_edit_user')::boolean, false)
        OR coalesce((coalesce(p_permissions, '{}'::jsonb)->>'can_clear_database')::boolean, false)
    ) THEN
        RAISE EXCEPTION 'Unauthorized: Non-administrators cannot create groups with administrative privileges.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.user_groups (name, description, permissions, is_active, created_at)
    VALUES (v_name, coalesce(p_description, ''), coalesce(p_permissions, '{}'::jsonb), true, clock_timestamp())
    RETURNING * INTO v_created;

    PERFORM le_portal_private.erp_write_audit_log(
        'user_groups', 'CREATE_GROUP', 'user_groups', v_created.id::text,
        format('Created user group %s', v_created.name),
        v_actor.username,
        NULL,
        jsonb_build_object('id', v_created.id, 'name', v_created.name)::text
    );

    RETURN jsonb_build_object(
        'success', true,
        'id', v_created.id,
        'group', to_jsonb(v_created)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_update_user_group(
    p_session_token text,
    p_group_id integer,
    p_name text DEFAULT NULL,
    p_description text DEFAULT NULL,
    p_permissions jsonb DEFAULT NULL,
    p_is_active boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_existing public.user_groups%ROWTYPE;
    v_updated public.user_groups%ROWTYPE;
    v_next_name text;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin')
       AND coalesce((v_perms->>'can_edit_groups')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: You do not have permission to update user groups.'
            USING ERRCODE = '42501';
    END IF;

    IF p_group_id IS NULL THEN
        RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_existing FROM public.user_groups WHERE id = p_group_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User group not found.' USING ERRCODE = 'P0002';
    END IF;

    IF lower(btrim(v_existing.name)) = 'super admin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can modify the Super Admin group.'
            USING ERRCODE = '42501';
    END IF;

    v_next_name := coalesce(nullif(btrim(coalesce(p_name, '')), ''), v_existing.name);

    IF lower(btrim(v_next_name)) = 'super admin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can name a group Super Admin.'
            USING ERRCODE = '42501';
    END IF;

    IF v_actor_role NOT IN ('admin', 'superadmin') AND p_permissions IS NOT NULL AND (
        lower(btrim(v_next_name)) IN ('super admin', 'admin', 'administrator')
        OR coalesce((p_permissions->>'can_edit_groups')::boolean, false)
        OR coalesce((p_permissions->>'can_create_user')::boolean, false)
        OR coalesce((p_permissions->>'can_delete_user')::boolean, false)
        OR coalesce((p_permissions->>'can_edit_user')::boolean, false)
        OR coalesce((p_permissions->>'can_clear_database')::boolean, false)
    ) THEN
        RAISE EXCEPTION 'Unauthorized: Non-administrators cannot grant administrative permissions to a group.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE public.user_groups
       SET name = v_next_name,
           description = coalesce(p_description, description),
           permissions = coalesce(p_permissions, permissions),
           is_active = coalesce(p_is_active, is_active)
     WHERE id = v_existing.id
    RETURNING * INTO v_updated;

    IF coalesce(v_updated.is_active, true) IS FALSE THEN
        UPDATE le_portal_private.erp_operator_sessions s
           SET revoked_at = clock_timestamp()
          FROM public.users u
         WHERE u.id = s.user_id
           AND u.group_id = v_updated.id
           AND s.revoked_at IS NULL;
    END IF;

    PERFORM le_portal_private.erp_write_audit_log(
        'user_groups', 'UPDATE_GROUP', 'user_groups', v_updated.id::text,
        format('Updated user group %s', v_updated.name),
        v_actor.username,
        jsonb_build_object('name', v_existing.name, 'is_active', v_existing.is_active)::text,
        jsonb_build_object('name', v_updated.name, 'is_active', v_updated.is_active)::text
    );

    RETURN jsonb_build_object('success', true, 'id', v_updated.id, 'group', to_jsonb(v_updated));
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_delete_user_group(
    p_session_token text,
    p_group_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_existing public.user_groups%ROWTYPE;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin')
       AND coalesce((v_perms->>'can_edit_groups')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Unauthorized: You do not have permission to delete user groups.'
            USING ERRCODE = '42501';
    END IF;

    IF p_group_id IS NULL THEN
        RAISE EXCEPTION 'Group ID is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_existing FROM public.user_groups WHERE id = p_group_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User group not found.' USING ERRCODE = 'P0002';
    END IF;

    IF lower(v_existing.name) = 'super admin' THEN
        RAISE EXCEPTION 'Protected system group Super Admin cannot be deleted.'
            USING ERRCODE = '42501';
    END IF;

    IF EXISTS (SELECT 1 FROM public.users WHERE group_id = v_existing.id) THEN
        RAISE EXCEPTION 'Cannot delete user group while users are still assigned to it.'
            USING ERRCODE = '23503';
    END IF;

    DELETE FROM public.user_groups WHERE id = v_existing.id;

    PERFORM le_portal_private.erp_write_audit_log(
        'user_groups', 'DELETE_GROUP', 'user_groups', v_existing.id::text,
        format('Deleted user group %s', v_existing.name),
        v_actor.username,
        jsonb_build_object('id', v_existing.id, 'name', v_existing.name)::text,
        NULL
    );

    RETURN jsonb_build_object('success', true, 'id', v_existing.id, 'deleted_name', v_existing.name);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Scoped Billing Customer Delete & Session Kick & Device Sessions & Clear Section
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.erp_delete_billing_customer(
    p_session_token text,
    p_customer_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_cust public.billing_customers%ROWTYPE;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin') THEN
        RAISE EXCEPTION 'Unauthorized: Admin or Super Admin access required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_customer_id IS NULL THEN
        RAISE EXCEPTION 'Customer ID is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_cust FROM public.billing_customers WHERE id = p_customer_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Customer not found.' USING ERRCODE = 'P0002';
    END IF;

    IF to_regclass('public.bills') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.bills WHERE customer_id = p_customer_id) THEN
            RAISE EXCEPTION 'CUSTOMER_HAS_BILLS: Cannot delete customer with existing billing history (use archival instead).'
                USING ERRCODE = '23503';
        END IF;
    END IF;
    IF to_regclass('public.customer_payments') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.customer_payments WHERE customer_id = p_customer_id) THEN
            RAISE EXCEPTION 'CUSTOMER_HAS_PAYMENTS: Cannot delete customer with payment ledger history.'
                USING ERRCODE = '23503';
        END IF;
    END IF;
    IF to_regclass('public.exchange_orders') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.exchange_orders WHERE customer_id = p_customer_id) THEN
            RAISE EXCEPTION 'CUSTOMER_HAS_EXCHANGES: Cannot delete customer with exchange order history.'
                USING ERRCODE = '23503';
        END IF;
    END IF;
    IF to_regclass('public.quotations') IS NOT NULL THEN
        BEGIN
            UPDATE public.quotations SET customer_id = NULL WHERE customer_id = p_customer_id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;
    IF to_regclass('public.customer_addresses') IS NOT NULL THEN
        BEGIN
            DELETE FROM public.customer_addresses WHERE customer_id = p_customer_id;
        EXCEPTION WHEN undefined_column THEN NULL;
        END;
    END IF;

    DELETE FROM public.billing_customers WHERE id = p_customer_id;

    PERFORM le_portal_private.erp_write_audit_log(
        'billing', 'DELETE_CUSTOMER', 'billing_customers', v_cust.id::text,
        format('Deleted billing customer %s', v_cust.name),
        v_actor.username,
        jsonb_build_object('id', v_cust.id, 'name', v_cust.name, 'phone', v_cust.phone)::text,
        NULL
    );

    RETURN jsonb_build_object('success', true, 'id', v_cust.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_kick_user_session(
    p_session_token text,
    p_target_user_id integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_actor_role text;
    v_target public.users%ROWTYPE;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    v_actor_role := lower(coalesce(v_actor.role, 'operator'));
    IF v_actor_role NOT IN ('superadmin', 'admin') THEN
        RAISE EXCEPTION 'Unauthorized: Admin or Superadmin role required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'Target user ID is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_target FROM public.users WHERE id = p_target_user_id LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user not found.' USING ERRCODE = 'P0002';
    END IF;

    IF lower(coalesce(v_target.role, '')) = 'superadmin' AND v_actor_role <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only Super Administrators can kick a Super Admin session.'
            USING ERRCODE = '42501';
    END IF;

    UPDATE le_portal_private.erp_operator_sessions
       SET revoked_at = clock_timestamp()
     WHERE user_id = v_target.id AND revoked_at IS NULL;

    UPDATE public.users
       SET is_online = false,
           force_logout = true,
           last_active_at = clock_timestamp()
     WHERE id = v_target.id;

    PERFORM le_portal_private.erp_write_audit_log(
        'auth', 'KICK_SESSION', 'users', v_target.id::text,
        format('Force-logged out user %s by %s', v_target.username, v_actor.username),
        v_actor.username
    );

    RETURN jsonb_build_object('success', true, 'user_id', v_target.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_get_device_sessions(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_rows jsonb;
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    IF lower(coalesce(v_actor.role, '')) <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Superadmin access required.'
            USING ERRCODE = '42501';
    END IF;

    IF to_regclass('public.device_sessions') IS NULL THEN
        RETURN '[]'::jsonb;
    END IF;

    SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.last_seen DESC NULLS LAST), '[]'::jsonb)
      INTO v_rows
      FROM public.device_sessions AS d;

    RETURN coalesce(v_rows, '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_clear_database_section(
    p_session_token text,
    p_section text,
    p_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor RECORD;
    v_perms jsonb;
    v_section text := lower(btrim(coalesce(p_section, '')));
    v_deleted integer := 0;
    v_now timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO v_actor FROM le_portal_private.erp_require_session_actor(p_session_token);
    v_perms := coalesce(v_actor.permissions, '{}'::jsonb);

    IF lower(coalesce(v_actor.role, '')) <> 'superadmin' THEN
        RAISE EXCEPTION 'Unauthorized: Only superadmin can perform this action.'
            USING ERRCODE = '42501';
    END IF;

    IF le_portal_private.erp_is_throttle_locked('erp_clear_db', v_actor.id::text, v_now) THEN
        PERFORM set_config('response.status', '403', true);
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'AUTH_RATE_LIMITED',
            'message', 'Too many failed password attempts. Try again in 15 minutes.'
        );
    END IF;

    IF NOT le_portal_private.erp_verify_password_hash(coalesce(p_password, ''), v_actor.password_hash) THEN
        PERFORM le_portal_private.erp_record_throttle_failure('erp_clear_db', v_actor.id::text, v_now);
        PERFORM set_config('response.status', '403', true);
        RETURN jsonb_build_object(
            'success', false,
            'error_code', 'INVALID_PASSWORD',
            'message', 'Authentication failed: Invalid password.'
        );
    END IF;

    PERFORM le_portal_private.erp_clear_throttle('erp_clear_db', v_actor.id::text);

    IF v_section = 'products' THEN
        DELETE FROM public.products WHERE id <> 0;
        GET DIAGNOSTICS v_deleted = ROW_COUNT;
    ELSIF v_section IN ('billing', 'accounting') THEN
        -- Respect fn_bills_no_hard_delete financial immutability guards explicitly
        RAISE EXCEPTION 'IMMUTABLE_LEDGER_POLICY: Hard deletion of posted billing/accounting history via desktop client is blocked by Migration 005/008; use database DBA archival procedures.'
            USING ERRCODE = '42501';
    ELSIF v_section = 'crm' THEN
        IF to_regclass('public.crm_tracking') IS NOT NULL THEN
            DELETE FROM public.crm_tracking WHERE id <> 0;
            GET DIAGNOSTICS v_deleted = ROW_COUNT;
        END IF;
    ELSIF v_section = 'notifications' THEN
        IF to_regclass('public.notifications') IS NOT NULL THEN
            DELETE FROM public.notifications WHERE id <> 0;
            GET DIAGNOSTICS v_deleted = ROW_COUNT;
        END IF;
    ELSE
        RAISE EXCEPTION 'Unsupported or disallowed clear-database section: %', v_section
            USING ERRCODE = '22023';
    END IF;

    PERFORM le_portal_private.erp_write_audit_log(
        'maintenance', 'CLEAR_SECTION', v_section, v_section,
        format('Cleared section %s (%s rows)', v_section, v_deleted),
        v_actor.username
    );

    RETURN jsonb_build_object('success', true, 'section', v_section, 'deleted_count', v_deleted);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Strict Least-Privilege Routine ACLs
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    fn_sig TEXT;
    fn_sigs TEXT[] := ARRAY[
        'public.erp_authenticate_operator(text, text, text, text, text)',
        'public.erp_revoke_operator_session(text)',
        'public.erp_verify_admin_password(text, text)',
        'public.erp_change_user_password(text, integer, text, text)',
        'public.erp_create_user(text, text, text, text, text, integer, text, text)',
        'public.erp_update_user(text, integer, text, text, integer, boolean, text, text, integer, text)',
        'public.erp_delete_user(text, integer)',
        'public.erp_create_user_group(text, text, text, jsonb)',
        'public.erp_update_user_group(text, integer, text, text, jsonb, boolean)',
        'public.erp_delete_user_group(text, integer)',
        'public.erp_delete_billing_customer(text, integer)',
        'public.erp_kick_user_session(text, integer)',
        'public.erp_get_device_sessions(text)',
        'public.erp_clear_database_section(text, text, text)'
    ];
    revoke_role TEXT;
BEGIN
    FOREACH fn_sig IN ARRAY fn_sigs LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn_sig);
        FOREACH revoke_role IN ARRAY ARRAY['anon', 'web_anon', 'authenticated', 'service_role', 'nas_connection_service', 'nas_replicator', 'le_erp_readonly'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = revoke_role) THEN
                EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', fn_sig, revoke_role);
            END IF;
        END LOOP;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO nas_authenticated', fn_sig);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_runtime') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO le_erp_runtime', fn_sig);
        END IF;
    END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
