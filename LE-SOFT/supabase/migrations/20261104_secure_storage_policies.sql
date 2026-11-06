-- ============================================================================
-- Migration 20261104_secure_storage_policies.sql
-- Harden Supabase Storage bucket 'make-order-files' (Phase 2.2 Security Hardened)
-- ============================================================================
-- Context:
-- Database security audit identified that storage.objects RLS policies for
-- bucket 'make-order-files' previously contained broad authenticated fallbacks
-- and exposed the authorization function in public schema with an arbitrary
-- auth_user_id argument.
--
-- This hardened migration:
-- 1. Creates a private schema `app_private` (hidden from PostgREST RPC).
-- 2. Creates a SECURITY DEFINER helper function `app_private.can_read_make_storage_object`
--    with `search_path = ''`, fully schema-qualified calls, and direct internal
--    derivation of caller identity from `auth.uid()` (zero parameter spoofing).
-- 3. Restricts storage.objects INSERT strictly to authenticated uploader (`owner_id = auth.uid()`).
-- 4. Restricts storage.objects SELECT to uploader (`owner_id = auth.uid()`) OR
--    legitimate staff authorized by business relationship via `app_private.can_read_make_storage_object`.
-- 5. Ensures service/replicated objects with NULL owner_id can ONLY be read via business authorization.
-- 6. Restricts storage.objects UPDATE and DELETE strictly to uploader (`owner_id = auth.uid()`).
-- 7. Eliminates deprecated `storage.objects.owner` references in favor of standard `owner_id`.
-- ============================================================================

-- 1. Ensure private schema exists and is not exposed to public/anonymous callers
CREATE SCHEMA IF NOT EXISTS app_private;
REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA app_private TO authenticated, service_role;

-- Drop legacy versions if they exist
DROP FUNCTION IF EXISTS public.can_read_make_storage_object(text, uuid);
DROP FUNCTION IF EXISTS public.can_read_make_storage_object(text);
DROP FUNCTION IF EXISTS app_private.can_read_make_storage_object(text, uuid);
DROP FUNCTION IF EXISTS app_private.can_read_make_storage_object(text);

-- 2. Helper function: Strict staff business authorization check
CREATE OR REPLACE FUNCTION app_private.can_read_make_storage_object(object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_auth_id uuid;
    staff_user RECORD;
    clean_role text;
BEGIN
    -- Derive authenticated user directly from auth.uid()
    current_auth_id := auth.uid();
    IF current_auth_id IS NULL OR object_name IS NULL OR pg_catalog.length(pg_catalog.btrim(object_name)) = 0 THEN
        RETURN false;
    END IF;

    -- 1. Identify active staff member from authenticated user ID
    SELECT id, role, is_active, group_id
    INTO staff_user
    FROM public.users
    WHERE auth_id = current_auth_id
      AND (is_active::text IN ('1', 'true'))
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    clean_role := pg_catalog.lower(pg_catalog.btrim(COALESCE(staff_user.role, '')));

    -- 2. Administrators, superadmins, and managers have global business access
    IF clean_role IN ('admin', 'superadmin', 'manager') THEN
        RETURN true;
    END IF;

    -- 3. Catalog product images are visible to all active staff members
    IF object_name LIKE 'product-images/%' THEN
        RETURN true;
    END IF;

    -- 4. Furniture designers have broad access to drawings, specs, and CAD models
    IF clean_role IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer') THEN
        RETURN true;
    END IF;

    -- 5. Factory managers have access to approved production drawings and stage photos
    IF clean_role IN ('factory_manager', 'factory manager', 'factory', 'operator', 'production') THEN
        IF EXISTS (
            SELECT 1 FROM public.make_orders o
            WHERE (o.is_approved IS TRUE OR o.is_approved::text = '1')
              AND (
                  (o.invoice_attachment_urls IS NOT NULL AND object_name = ANY(o.invoice_attachment_urls))
                  OR (o.pdf_urls IS NOT NULL AND object_name = ANY(o.pdf_urls))
                  OR (o.current_stage_photo IS NOT NULL AND o.current_stage_photo = object_name)
                  OR EXISTS (
                      SELECT 1 FROM public.make_order_items oi
                      WHERE oi.order_id = o.id
                        AND (
                            (oi.technical_drawing_url IS NOT NULL AND oi.technical_drawing_url = object_name)
                            OR (oi.pdf_urls IS NOT NULL AND object_name = ANY(oi.pdf_urls))
                        )
                  )
              )
        ) THEN
            RETURN true;
        END IF;

        IF object_name LIKE 'cad-models/%' OR object_name LIKE 'technical-drawings/%' THEN
            RETURN true;
        END IF;
    END IF;

    -- 6. Salesperson access: strictly restricted to orders assigned to them or costing requests created by them
    IF clean_role IN ('salesman', 'salesperson', 'sales') THEN
        -- Check if file is linked to salesperson's own order
        IF EXISTS (
            SELECT 1 FROM public.make_orders o
            WHERE o.salesman_id = staff_user.id
              AND (
                  (o.invoice_attachment_urls IS NOT NULL AND object_name = ANY(o.invoice_attachment_urls))
                  OR (o.pdf_urls IS NOT NULL AND object_name = ANY(o.pdf_urls))
                  OR (o.current_stage_photo IS NOT NULL AND o.current_stage_photo = object_name)
                  OR EXISTS (
                      SELECT 1 FROM public.make_order_items oi
                      WHERE oi.order_id = o.id
                        AND (
                            (oi.technical_drawing_url IS NOT NULL AND oi.technical_drawing_url = object_name)
                            OR (oi.pdf_urls IS NOT NULL AND object_name = ANY(oi.pdf_urls))
                        )
                  )
              )
        ) THEN
            RETURN true;
        END IF;

        -- Check if file is linked to salesperson's costing request
        IF EXISTS (
            SELECT 1 FROM public.make_costing_requests cr
            WHERE cr.requested_by = staff_user.id
              AND (
                  (cr.file_urls IS NOT NULL AND object_name = ANY(cr.file_urls))
                  OR EXISTS (
                      SELECT 1 FROM public.make_costing_request_items cri
                      WHERE cri.request_id = cr.id
                        AND (
                            (cri.product_drawing_url IS NOT NULL AND cri.product_drawing_url = object_name)
                            OR (cri.blueprint_url IS NOT NULL AND cri.blueprint_url = object_name)
                            OR (cri.file_urls IS NOT NULL AND object_name = ANY(cri.file_urls))
                        )
                  )
              )
        ) THEN
            RETURN true;
        END IF;
    END IF;

    -- Fail closed: Unrelated staff member cannot read other salesmen's private attachments
    RETURN false;
END;
$$;

-- Restrict execution: anonymous callers and public cannot execute; authenticated and service_role can
REVOKE ALL ON FUNCTION app_private.can_read_make_storage_object(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.can_read_make_storage_object(text) TO authenticated, service_role;

-- 3. Configure bucket and storage.objects RLS policies
DO $$
BEGIN
    -- 1. Enforce private bucket status
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
        UPDATE storage.buckets
        SET public = false
        WHERE id = 'make-order-files';
    END IF;

    -- 2. Reconcile storage.objects RLS policies
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'objects') THEN
        -- Drop all legacy and unverified policies
        DROP POLICY IF EXISTS "Authenticated users can upload objects to make-order-files" ON storage.objects;
        DROP POLICY IF EXISTS "Authenticated users can select objects from make-order-files" ON storage.objects;
        DROP POLICY IF EXISTS "Authenticated users can update objects in make-order-files" ON storage.objects;
        DROP POLICY IF EXISTS "make_order_files_authenticated_upload" ON storage.objects;
        DROP POLICY IF EXISTS "make_order_files_authenticated_select" ON storage.objects;
        DROP POLICY IF EXISTS "make_order_files_authenticated_update" ON storage.objects;
        DROP POLICY IF EXISTS "make_order_files_authenticated_delete" ON storage.objects;
        DROP POLICY IF EXISTS "make_order_files_service_role_all" ON storage.objects;

        -- Service role has full access to all objects in make-order-files
        -- (Used by server gateway for presigned URLs and replication worker)
        CREATE POLICY "make_order_files_service_role_all"
            ON storage.objects
            FOR ALL
            TO service_role
            USING (bucket_id = 'make-order-files')
            WITH CHECK (bucket_id = 'make-order-files');

        -- Authenticated users may upload objects only with owner_id matching their auth.uid()
        CREATE POLICY "make_order_files_authenticated_upload"
            ON storage.objects
            FOR INSERT
            TO authenticated
            WITH CHECK (
                bucket_id = 'make-order-files'
                AND (NULLIF(owner_id, '')::text = (auth.uid())::text)
            );

        -- Authenticated users may read objects they own OR objects authorized by business relationship
        -- Null-owner objects (service/replication created) can ONLY be accessed if business function returns true
        CREATE POLICY "make_order_files_authenticated_select"
            ON storage.objects
            FOR SELECT
            TO authenticated
            USING (
                bucket_id = 'make-order-files'
                AND (
                    (NULLIF(owner_id, '')::text = (auth.uid())::text)
                    OR app_private.can_read_make_storage_object(name)
                )
            );

        -- Authenticated users may update ONLY objects they personally uploaded
        CREATE POLICY "make_order_files_authenticated_update"
            ON storage.objects
            FOR UPDATE
            TO authenticated
            USING (
                bucket_id = 'make-order-files'
                AND (NULLIF(owner_id, '')::text = (auth.uid())::text)
            )
            WITH CHECK (
                bucket_id = 'make-order-files'
                AND (NULLIF(owner_id, '')::text = (auth.uid())::text)
            );

        -- Authenticated users may delete ONLY objects they personally uploaded
        CREATE POLICY "make_order_files_authenticated_delete"
            ON storage.objects
            FOR DELETE
            TO authenticated
            USING (
                bucket_id = 'make-order-files'
                AND (NULLIF(owner_id, '')::text = (auth.uid())::text)
            );
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
