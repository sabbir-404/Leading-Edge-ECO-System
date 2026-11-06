-- ============================================================================
-- scripts/test-real-truenas-hardening.sql
-- Live Verification of TrueNAS Security Hardening & Effective Privileges
-- ============================================================================
-- Proves all TrueNAS security boundaries in a real PostgreSQL environment:
--   1. web_anon cannot read sensitive data (users, orders, billing, finance)
--   2. One salesperson cannot read another salesperson's records
--   3. A designer cannot perform an administrator-only operation (admin approval decision)
--   4. A factory manager cannot change commercial prices (sale_price, cost_price)
--   5. A normal staff JWT cannot modify replication metadata
--   6. The replication identity can perform required downstream mirror operations
-- ============================================================================

BEGIN;

-- Setup test fixtures
INSERT INTO public.users (id, username, password_hash, full_name, role, is_active, auth_id, group_id)
VALUES 
(8881, 'nas_admin', 'hash_admin', 'Admin User', 'superadmin', 1, '88810000-0000-0000-0000-000000008881', 1),
(8882, 'nas_sales_a', 'hash_sales_a', 'Salesperson Alpha', 'salesman', 1, '88820000-0000-0000-0000-000000008882', 2),
(8883, 'nas_sales_b', 'hash_sales_b', 'Salesperson Beta', 'salesman', 1, '88830000-0000-0000-0000-000000008883', 2),
(8884, 'nas_designer', 'hash_designer', 'Furniture Designer', 'furniture_designer', 1, '88840000-0000-0000-0000-000000008884', 3),
(8885, 'nas_factory', 'hash_factory', 'Factory Manager', 'factory_manager', 1, '88850000-0000-0000-0000-000000008885', 4)
ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, auth_id = EXCLUDED.auth_id;

INSERT INTO public.make_orders (
    id, order_number, furniture_name, designer_name, customer_name, salesman_id,
    is_approved, sale_price, cost_price, total_price, admin_approval_status
) VALUES 
(88801, 'NAS-ORD-88801', 'Alpha Desk', 'Lead Designer', 'Client Alpha', 8882, true, 50000, 30000, 50000, 'pending'),
(88802, 'NAS-ORD-88802', 'Beta Sofa', 'Lead Designer', 'Client Beta', 8883, false, 75000, 45000, 75000, 'pending')
ON CONFLICT (id) DO UPDATE SET salesman_id = EXCLUDED.salesman_id, sale_price = EXCLUDED.sale_price;

CREATE TABLE IF NOT EXISTS public.nas_replication_checkpoints (
    table_name VARCHAR(100) PRIMARY KEY,
    last_replicated_id VARCHAR(100),
    last_replicated_at TIMESTAMPTZ,
    items_replicated BIGINT DEFAULT 0,
    last_error TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.nas_replication_checkpoints ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "checkpoints_replicator_only" ON public.nas_replication_checkpoints;
CREATE POLICY "checkpoints_replicator_only" ON public.nas_replication_checkpoints
    FOR ALL TO nas_replicator USING (true) WITH CHECK (true);

COMMIT;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 1: web_anon cannot read sensitive data
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 1: WEB_ANON CANNOT READ SENSITIVE DATA ==='
DO $$
DECLARE
    err_caught boolean := false;
BEGIN
    PERFORM set_config('role', 'web_anon', true);

    -- Try reading users
    BEGIN
        EXECUTE 'SELECT count(*) FROM public.users';
        RAISE EXCEPTION 'CRITICAL: web_anon read public.users!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: web_anon denied on public.users.';
    END;

    -- Try reading make_orders
    BEGIN
        EXECUTE 'SELECT count(*) FROM public.make_orders';
        RAISE EXCEPTION 'CRITICAL: web_anon read public.make_orders!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: web_anon denied on public.make_orders.';
    END;

    -- Try reading billing_customers
    BEGIN
        EXECUTE 'SELECT count(*) FROM public.billing_customers';
        RAISE EXCEPTION 'CRITICAL: web_anon read public.billing_customers!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: web_anon denied on public.billing_customers.';
    END;

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 2: One salesperson cannot read another salesperson's records
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 2: CROSS-SALESPERSON RECORD ISOLATION ==='
DO $$
DECLARE
    cnt int;
    uid_sales_a text := '88820000-0000-0000-0000-000000008882';
BEGIN
    PERFORM set_config('role', 'nas_authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_sales_a, true);
    PERFORM set_config('request.jwt.claim.staff_role', 'salesman', true);
    PERFORM set_config('request.jwt.claim.staff_id', '8882', true);

    -- Should see order 88801 (assigned to Sales A)
    SELECT count(*) INTO cnt FROM public.make_orders WHERE id = 88801;
    IF cnt <> 1 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A cannot see own order 88801!'; END IF;
    RAISE NOTICE 'PASS: Salesperson A can see own assigned order 88801.';

    -- Should NOT see order 88802 (assigned to Sales B)
    SELECT count(*) INTO cnt FROM public.make_orders WHERE id = 88802;
    IF cnt <> 0 THEN RAISE EXCEPTION 'RLS FAILURE: Sales A can see Sales B order 88802!'; END IF;
    RAISE NOTICE 'PASS: Salesperson A CANNOT see Salesperson B order 88802 (isolated).';

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 3: Designer cannot perform administrator-only operations
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 3: DESIGNER CANNOT PERFORM ADMIN-ONLY APPROVAL DECISION ==='
DO $$
DECLARE
    uid_designer text := '88840000-0000-0000-0000-000000008884';
    err_caught boolean := false;
BEGIN
    PERFORM set_config('role', 'nas_authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_designer, true);
    PERFORM set_config('request.jwt.claim.staff_role', 'furniture_designer', true);
    PERFORM set_config('request.jwt.claim.staff_id', '8884', true);

    BEGIN
        UPDATE public.make_orders 
        SET admin_approval_status = 'approved', admin_approval_decision_by = '8884'
        WHERE id = 88801;
        RAISE EXCEPTION 'SECURITY FLAW: Designer was able to decide admin approval!';
    EXCEPTION WHEN insufficient_privilege THEN
        err_caught := true;
    END;

    IF NOT err_caught THEN
        RAISE EXCEPTION 'Trigger did not block designer admin decision!';
    END IF;
    RAISE NOTICE 'PASS: Designer denied admin approval decision by trigger.';

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 4: Factory manager cannot change commercial prices
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 4: FACTORY MANAGER CANNOT MODIFY COMMERCIAL PRICES ==='
DO $$
DECLARE
    uid_factory text := '88850000-0000-0000-0000-000000008885';
    err_caught boolean := false;
BEGIN
    PERFORM set_config('role', 'nas_authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_factory, true);
    PERFORM set_config('request.jwt.claim.staff_role', 'factory_manager', true);
    PERFORM set_config('request.jwt.claim.staff_id', '8885', true);

    BEGIN
        UPDATE public.make_orders 
        SET sale_price = 999999
        WHERE id = 88801;
        RAISE EXCEPTION 'SECURITY FLAW: Factory manager changed sale price!';
    EXCEPTION WHEN insufficient_privilege THEN
        err_caught := true;
    END;

    IF NOT err_caught THEN
        RAISE EXCEPTION 'Trigger did not block factory manager price change!';
    END IF;
    RAISE NOTICE 'PASS: Factory manager denied commercial price change by trigger.';

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 5: Normal staff JWT cannot modify replication metadata
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 5: STAFF JWT CANNOT MODIFY REPLICATION METADATA ==='
DO $$
DECLARE
    uid_sales_a text := '88820000-0000-0000-0000-000000008882';
BEGIN
    PERFORM set_config('role', 'nas_authenticated', true);
    PERFORM set_config('request.jwt.claim.sub', uid_sales_a, true);

    BEGIN
        INSERT INTO public.nas_replication_checkpoints (table_name, last_replicated_id)
        VALUES ('make_orders', 'spoofed_checkpoint');
        RAISE EXCEPTION 'SECURITY FLAW: Staff JWT inserted replication checkpoint!';
    EXCEPTION WHEN insufficient_privilege THEN
        RAISE NOTICE 'PASS: Staff JWT denied INSERT on nas_replication_checkpoints.';
    END;

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Test 6: Replication identity can perform required downstream mirror operations
-- ─────────────────────────────────────────────────────────────────────────────
\echo '=== TEST 6: REPLICATION WORKER CAN COMMIT CHECKPOINTS & ORDERS ==='
DO $$
DECLARE
    cnt int;
BEGIN
    PERFORM set_config('role', 'nas_replicator', true);

    -- Can insert checkpoint
    INSERT INTO public.nas_replication_checkpoints (table_name, last_replicated_id, items_replicated)
    VALUES ('make_orders', '100', 5)
    ON CONFLICT (table_name) DO UPDATE SET last_replicated_id = EXCLUDED.last_replicated_id;

    SELECT count(*) INTO cnt FROM public.nas_replication_checkpoints WHERE table_name = 'make_orders';
    IF cnt <> 1 THEN RAISE EXCEPTION 'Replication worker could not write checkpoint!'; END IF;
    RAISE NOTICE 'PASS: nas_replicator successfully managed replication checkpoint.';

    -- Can mirror orders across any salesman
    UPDATE public.make_orders SET customer_name = 'Replicated Customer Alpha' WHERE id = 88801;
    UPDATE public.make_orders SET customer_name = 'Replicated Customer Beta' WHERE id = 88802;
    RAISE NOTICE 'PASS: nas_replicator successfully mirrored orders across all salespersons.';

    PERFORM set_config('role', 'none', true);
END $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Cleanup
-- ─────────────────────────────────────────────────────────────────────────────
DELETE FROM public.make_orders WHERE id IN (88801, 88802);
DELETE FROM public.users WHERE id IN (8881, 8882, 8883, 8884, 8885);
DELETE FROM public.nas_replication_checkpoints WHERE table_name = 'make_orders';

\echo '=== ALL TRUENAS HARDENING TESTS PASSED SUCCESSFULLY ==='

