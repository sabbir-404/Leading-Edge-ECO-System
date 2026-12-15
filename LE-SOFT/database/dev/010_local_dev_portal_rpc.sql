-- ============================================================================
-- LE-SOFT Local Development Profile — WordPress Portal Staff Auth RPC Parity
-- ============================================================================
-- Implements public.portal_authenticate_staff(text, text, text, text) matching
-- migration 007's GRANT signature and live TrueNAS PostgREST behavior so local
-- Docker PHP <-> PostgREST <-> Electron tests execute the real server-side
-- authentication boundary without ever exposing public.users.password_hash.
--
-- LOCAL DEVELOPMENT ONLY. Applied after 007/008/009.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.portal_authenticate_staff(
    p_login text,
    p_password text,
    p_client_ip text DEFAULT NULL,
    p_gateway_ip text DEFAULT NULL
)
RETURNS TABLE (
    id integer,
    username text,
    full_name text,
    role text,
    is_active integer,
    group_id integer,
    email text,
    phone text,
    user_groups jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_request_role text;
    v_login text;
    v_user public.users%ROWTYPE;
    v_group jsonb;
    v_group_active boolean := true;
BEGIN
    v_request_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        NULLIF(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', ''),
        ''
    );

    -- Fail closed for anonymous callers (web_anon / anon)
    IF v_request_role IN ('web_anon', 'anon') THEN
        RAISE EXCEPTION 'Portal staff authentication requires an authenticated service JWT.'
            USING ERRCODE = '42501';
    END IF;

    v_login := btrim(coalesce(p_login, ''));
    IF v_login = '' OR coalesce(p_password, '') = '' THEN
        RETURN;
    END IF;

    SELECT u.*
      INTO v_user
      FROM public.users AS u
     WHERE lower(u.username) = lower(v_login)
        OR (u.email IS NOT NULL AND lower(u.email) = lower(v_login))
     ORDER BY (lower(u.username) = lower(v_login)) DESC, u.id ASC
     LIMIT 1;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF coalesce(v_user.is_active, 0) <> 1 THEN
        RETURN;
    END IF;

    IF v_user.group_id IS NOT NULL THEN
        SELECT coalesce(g.is_active, true),
               jsonb_build_object(
                   'id', g.id,
                   'name', g.name,
                   'description', g.description,
                   'permissions', g.permissions,
                   'is_active', g.is_active
               )
          INTO v_group_active, v_group
          FROM public.user_groups AS g
         WHERE g.id = v_user.group_id
         LIMIT 1;

        IF v_group_active IS NOT TRUE THEN
            RETURN;
        END IF;
    END IF;

    IF v_user.password_hash IS NULL OR v_user.password_hash = '' THEN
        RETURN;
    END IF;

    -- Verify hash inside PostgreSQL via canonical verifier (supports $2a$/$2b$/$2y$); password_hash never leaves DB
    IF NOT le_portal_private.erp_verify_password_hash(p_password, v_user.password_hash) THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        v_user.id,
        v_user.username,
        v_user.full_name,
        v_user.role,
        v_user.is_active,
        v_user.group_id,
        v_user.email,
        v_user.phone,
        coalesce(v_group, '{}'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.portal_authenticate_staff(text, text, text, text) FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON FUNCTION public.portal_authenticate_staff(text, text, text, text) FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
        REVOKE ALL ON FUNCTION public.portal_authenticate_staff(text, text, text, text) FROM web_anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        GRANT EXECUTE ON FUNCTION public.portal_authenticate_staff(text, text, text, text) TO nas_authenticated;
    END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
