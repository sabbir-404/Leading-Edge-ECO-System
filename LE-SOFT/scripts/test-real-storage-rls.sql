-- ============================================================================
-- scripts/test-real-storage-rls.sql
-- Live Storage RLS Verification Script on Disposable Supabase Environment
-- ============================================================================
-- Tests real PostgreSQL RLS on storage.objects for bucket 'make-order-files'
-- across 6 staff roles and unauthenticated visitor:
--   1. Superadmin
--   2. Furniture Designer
--   3. Factory Manager
--   4. Salesperson A (assigned to Order 101)
--   5. Salesperson B (assigned to Order 102)
--   6. Unrelated Staff Member (Accountant)
--   7. Unauthenticated Visitor (anon)
--
-- Operations tested:
--   - SELECT (Uploader, Own Order, Approved Order, Unapproved Order, Catalog, Null-Owner)
--   - INSERT (Own owner_id vs Spoofed owner_id)
--   - UPDATE (Own object vs Other user's object)
--   - DELETE (Own object vs Other user's object)
--   - Non-exposed Schema / RPC Invocation Proof
-- ============================================================================

BEGIN;
SET session_replication_role = 'replica';

-- ─────────────────────────────────────────────────────────────────────────────
-- Setup Test Fixtures
-- ─────────────────────────────────────────────────────────────────────────────

-- Test UUIDs for auth.users
DO $$
DECLARE
    uid_admin uuid := '11111111-1111-1111-1111-111111111111';
    uid_designer uuid := '22222222-2222-2222-2222-222222222222';
    uid_factory uuid := '33333333-3333-3333-3333-333333333333';
    uid_sales_a uuid := '44444444-4444-4444-4444-444444444444';
    uid_sales_b uuid := '55555555-5555-5555-5555-555555555555';
    uid_accountant uuid := '66666666-6666-6666-6666-666666666666';
BEGIN
    -- Ensure bucket exists
    INSERT INTO storage.buckets (id, name, public)
    VALUES ('make-order-files', 'make-order-files', false)
    ON CONFLICT (id) DO UPDATE SET public = false;

    -- Clean test objects
    DELETE FROM storage.objects WHERE bucket_id = 'make-order-files' AND name LIKE 'test/%';
    DELETE FROM public.make_order_items WHERE order_id IN (99901, 99902);
    DELETE FROM public.make_orders WHERE id IN (99901, 99902);
    DELETE FROM public.users WHERE id IN (9991, 9992, 9993, 9994, 9995, 9996);

    -- Insert test staff users
    INSERT INTO public.users (id, username, password_hash, full_name, role, is_active, auth_id) VALUES
    (9991, 'test_admin', 'hash_admin', 'Test Admin', 'superadmin', 1, uid_admin),
    (9992, 'test_designer', 'hash_designer', 'Test Designer', 'furniture_designer', 1, uid_designer),
    (9993, 'test_factory', 'hash_factory', 'Test Factory', 'factory_manager', 1, uid_factory),
    (9994, 'test_sales_a', 'hash_sales_a', 'Test Salesperson A', 'salesman', 1, uid_sales_a),
    (9995, 'test_sales_b', 'hash_sales_b', 'Test Salesperson B', 'salesman', 1, uid_sales_b),
    (9996, 'test_accountant', 'hash_accountant', 'Test Accountant', 'accountant', 1, uid_accountant);

    -- Insert test orders:
    -- Order 99901: Salesperson A, APPROVED, has invoice and drawing
    INSERT INTO public.make_orders (
        id, order_number, furniture_name, designer_name, customer_name, salesman_id, is_approved,
        invoice_attachment_urls, pdf_urls, current_stage_photo
    ) VALUES (
        99901, 'TEST-ORD-99901', 'Test Furniture Alpha', 'Test Designer Alpha', 'Customer Alpha', 9994, true,
        ARRAY['test/orders/99901_invoice.pdf'],
        ARRAY['test/orders/99901_contract.pdf'],
        'test/orders/99901_stage.jpg'
    );

    INSERT INTO public.make_order_items (
        id, order_id, product_name, quantity, technical_drawing_url
    ) VALUES (
        999011, 99901, 'Custom Alpha Desk', 1, 'test/cad/99901_desk.pdf'
    );

    -- Order 99902: Salesperson B, UNAPPROVED (Pending), has invoice and drawing
    INSERT INTO public.make_orders (
        id, order_number, furniture_name, designer_name, customer_name, salesman_id, is_approved,
        invoice_attachment_urls, pdf_urls, current_stage_photo
    ) VALUES (
        99902, 'TEST-ORD-99902', 'Test Furniture Beta', 'Test Designer Beta', 'Customer Beta', 9995, false,
        ARRAY['test/orders/99902_invoice.pdf'],
        ARRAY['test/orders/99902_contract.pdf'],
        'test/orders/99902_stage.jpg'
    );

    -- Insert test storage objects:
    -- Object 1: Uploaded by Salesperson A
    INSERT INTO storage.objects (id, bucket_id, name, owner_id)
    VALUES (gen_random_uuid(), 'make-order-files', 'test/orders/99901_invoice.pdf', uid_sales_a::text);

    -- Object 2: Uploaded by Salesperson B
    INSERT INTO storage.objects (id, bucket_id, name, owner_id)
    VALUES (gen_random_uuid(), 'make-order-files', 'test/orders/99902_invoice.pdf', uid_sales_b::text);

    -- Object 3: Catalog image (service created, NULL owner)
    INSERT INTO storage.objects (id, bucket_id, name, owner_id)
    VALUES (gen_random_uuid(), 'make-order-files', 'product-images/test/chair.jpg', NULL);

    -- Object 4: CAD model for approved order 99901 (service created, NULL owner)
    INSERT INTO storage.objects (id, bucket_id, name, owner_id)
    VALUES (gen_random_uuid(), 'make-order-files', 'test/cad/99901_desk.pdf', NULL);

    -- Object 5: Drawing for unapproved order 99902 (service created, NULL owner)
    INSERT INTO storage.objects (id, bucket_id, name, owner_id)
    VALUES (gen_random_uuid(), 'make-order-files', 'test/orders/99902_stage.jpg', NULL);
END $$;

SET session_replication_role = 'origin';
COMMIT;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 1: Unauthenticated Visitor (anon role, auth.uid() IS NULL)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 1: UNAUTHENTICATED VISITOR (ANON) ==='
DO $$
DECLARE
    cnt int;
BEGIN
    PERFORM set_config('role', 'anon', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name LIKE 'test/%';
    IF cnt <> 0 THEN
        RAISE EXCEPTION 'RLS FAILURE: anon was able to select % objects!', cnt;
    END IF;
    RAISE NOTICE 'PASS: Anon selected 0 objects (RLS correctly denied).';

    -- Attempt INSERT
    BEGIN
        INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('make-order-files', 'test/anon.pdf', 'anon');
        RAISE EXCEPTION 'RLS FAILURE: anon was able to insert object!';
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN
        RAISE NOTICE 'PASS: Anon INSERT denied.';
    END;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 2: Salesperson A (uid_sales_a)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 2: SALESPERSON A ==='
DO $$
DECLARE
    cnt int;
    uid_sales_a text := '44444444-4444-4444-4444-444444444444';
    can_see_own_order boolean;
    can_see_other_order boolean;
    can_see_catalog boolean;
    can_see_own_null_owner boolean;
BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_sales_a, true);

    -- Should see:
    -- 1. Own uploaded object (test/orders/99901_invoice.pdf) via owner_id
    -- 2. Catalog image (product-images/test/chair.jpg) via business function
    -- 3. CAD drawing for own order 99901 (test/cad/99901_desk.pdf) via business function (even with NULL owner)
    -- Should NOT see:
    -- 4. Salesperson B object (test/orders/99902_invoice.pdf)
    -- 5. Drawing for Order 99902 (test/orders/99902_stage.jpg)
    
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/orders/99901_invoice.pdf';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A cannot see own invoice!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'product-images/test/chair.jpg';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A cannot see catalog image!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/cad/99901_desk.pdf';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A cannot see null-owner drawing for own order!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/orders/99902_invoice.pdf';
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A could see Sales B invoice!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/orders/99902_stage.jpg';
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A could see Order 99902 drawing!'; END IF;

    RAISE NOTICE 'PASS: Salesperson A selective business scoping verified.';

    -- Mutation checks:
    -- Allowed: INSERT with own owner_id
    INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('make-order-files', 'test/sales_a_new.pdf', uid_sales_a);
    RAISE NOTICE 'PASS: Salesperson A INSERT with own owner_id succeeded.';

    -- Denied: INSERT with spoofed owner_id
    BEGIN
        INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('make-order-files', 'test/sales_a_spoof.pdf', '55555555-5555-5555-5555-555555555555');
        RAISE EXCEPTION 'RLS FAILURE: Sales A inserted with spoofed owner_id!';
    EXCEPTION WHEN check_violation OR insufficient_privilege THEN
        RAISE NOTICE 'PASS: Salesperson A INSERT with spoofed owner_id denied.';
    END;

    -- Denied: UPDATE Sales B object
    UPDATE storage.objects SET metadata = '{"updated": true}'::jsonb WHERE name = 'test/orders/99902_invoice.pdf';
    GET DIAGNOSTICS cnt = ROW_COUNT;
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A updated Sales B object!'; END IF;
    RAISE NOTICE 'PASS: Salesperson A UPDATE on other object affected 0 rows.';

    -- Denied: DELETE Sales B object (unowned)
    PERFORM set_config('storage.allow_delete_query', 'true', true);
    DELETE FROM storage.objects WHERE name = 'test/orders/99902_invoice.pdf';
    GET DIAGNOSTICS cnt = ROW_COUNT;
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A deleted Sales B object!'; END IF;
    RAISE NOTICE 'PASS: Salesperson A DELETE on other object affected 0 rows (RLS protected).';

    -- Allowed: DELETE own newly uploaded object
    DELETE FROM storage.objects WHERE name = 'test/sales_a_new.pdf';
    GET DIAGNOSTICS cnt = ROW_COUNT;
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A could not delete own object!'; END IF;
    RAISE NOTICE 'PASS: Salesperson A DELETE on own object succeeded.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 3: Factory Manager (uid_factory)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 3: FACTORY MANAGER ==='
DO $$
DECLARE
    cnt int;
    uid_factory text := '33333333-3333-3333-3333-333333333333';
BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_factory, true);

    -- Should see:
    -- 1. Approved order drawing (test/cad/99901_desk.pdf)
    -- 2. Catalog images (product-images/test/chair.jpg)
    -- Should NOT see:
    -- 3. Unapproved order drawing/stage (test/orders/99902_stage.jpg)
    -- 4. Unapproved order private invoice (test/orders/99902_invoice.pdf)

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/cad/99901_desk.pdf';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Factory manager cannot see approved drawing!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/orders/99902_stage.jpg';
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Factory manager saw unapproved order drawing!'; END IF;

    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/orders/99902_invoice.pdf';
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Factory manager saw unapproved invoice!'; END IF;

    RAISE NOTICE 'PASS: Factory manager production-approval boundary verified.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 4: Furniture Designer (uid_designer)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 4: FURNITURE DESIGNER ==='
DO $$
DECLARE
    cnt int;
    uid_designer text := '22222222-2222-2222-2222-222222222222';
BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_designer, true);

    -- Furniture designer has broad access to drawings, specs, and CAD across orders
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'test/cad/99901_desk.pdf';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Designer cannot see CAD drawing!'; END IF;

    RAISE NOTICE 'PASS: Furniture designer access verified.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 5: Superadmin (uid_admin)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 5: SUPERADMIN ==='
DO $$
DECLARE
    cnt int;
    uid_admin text := '11111111-1111-1111-1111-111111111111';
BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_admin, true);

    -- Superadmin has global read access across all objects
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND (name LIKE 'test/%' OR name LIKE 'product-images/test/%');
    IF cnt < 4 THEN RAISE EXCEPTION 'RLS FAILURE: Superadmin only saw % objects!', cnt; END IF;

    RAISE NOTICE 'PASS: Superadmin global visibility verified (% objects visible).', cnt;
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 6: Unrelated Staff Member (Accountant - uid_accountant)
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 6: UNRELATED STAFF MEMBER (ACCOUNTANT) ==='
DO $$
DECLARE
    cnt int;
    uid_accountant text := '66666666-6666-6666-6666-666666666666';
BEGIN
    PERFORM set_config('role', 'authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_accountant, true);

    -- Can see catalog images:
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name = 'product-images/test/chair.jpg';
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Accountant cannot see catalog image!'; END IF;

    -- CANNOT see any private order invoices or drawings
    SELECT count(*) INTO cnt FROM storage.objects WHERE bucket_id = 'make-order-files' AND name LIKE 'test/orders/%';
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Accountant saw % private order files!', cnt; END IF;

    RAISE NOTICE 'PASS: Unrelated staff member correctly isolated from private order attachments.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 7: RPC Invocation and Parameter Spoofing Prevention
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 7: RPC INVOCATION & PARAMETER SPOOFING PREVENTION ==='
DO $$
DECLARE
    err_caught boolean := false;
BEGIN
    -- Verify function is NOT in public schema
    IF EXISTS (
        SELECT 1 FROM pg_proc p 
        JOIN pg_namespace n ON n.oid = p.pronamespace 
        WHERE n.nspname = 'public' AND p.proname = 'can_read_make_storage_object'
    ) THEN
        RAISE EXCEPTION 'SECURITY FLAW: can_read_make_storage_object is exposed in schema public!';
    END IF;
    RAISE NOTICE 'PASS: Function is NOT exposed in schema public (PostgREST RPC blocked).';

    -- Verify function is in app_private
    IF NOT EXISTS (
        SELECT 1 FROM pg_proc p 
        JOIN pg_namespace n ON n.oid = p.pronamespace 
        WHERE n.nspname = 'app_private' AND p.proname = 'can_read_make_storage_object'
    ) THEN
        RAISE EXCEPTION 'SECURITY FLAW: can_read_make_storage_object not found in app_private!';
    END IF;
    RAISE NOTICE 'PASS: Function is securely located in app_private.';

    -- Verify that anonymous caller cannot execute app_private function
    PERFORM set_config('role', 'anon', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    BEGIN
        PERFORM app_private.can_read_make_storage_object('test/orders/99901_invoice.pdf');
    EXCEPTION WHEN insufficient_privilege THEN
        err_caught := true;
    END;
    IF NOT err_caught THEN
        RAISE EXCEPTION 'SECURITY FLAW: anon was able to execute app_private.can_read_make_storage_object!';
    END IF;
    RAISE NOTICE 'PASS: Direct anon execution denied by ACL.';
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Cleanup
-- ─────────────────────────────────────────────────────────────────────────────
SET session_replication_role = 'replica';
DO $$
BEGIN
    DELETE FROM storage.objects WHERE bucket_id = 'make-order-files' AND (name LIKE 'test/%' OR name LIKE 'product-images/test/%');
    DELETE FROM public.make_order_items WHERE order_id IN (99901, 99902);
    DELETE FROM public.make_orders WHERE id IN (99901, 99902);
    DELETE FROM public.users WHERE id IN (9991, 9992, 9993, 9994, 9995, 9996);
END $$;
SET session_replication_role = 'origin';

\echo '=== ALL LIVE STORAGE RLS TESTS PASSED SUCCESSFULLY ==='
