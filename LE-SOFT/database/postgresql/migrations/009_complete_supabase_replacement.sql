-- ============================================================================
-- Migration 009: Complete Supabase Replacement & Schema Parity on TrueNAS PG
-- ============================================================================
-- Applies cleanly on TrueNAS PostgreSQL (after 007 & 008) to:
--   1. Reconcile all missing columns on bills, ledgers, products, make_orders.
--   2. Create all 19 operational tables that existed in Supabase but were
--      missing on TrueNAS PostgreSQL (without any auth.users foreign keys).
--   3. Create idempotent stock & outbox RPCs (093/094 + increment/decrement).
--   4. Create system_broadcasts table (replaces Supabase Realtime broadcasts).
--   5. Create erp_validate_operator_session(text) RPC (replaces Supabase Auth
--      /auth/v1/user verification for Hostinger WordPress portal publishing).
--   6. Enforce 007-consistent least-privilege RLS & role grants (zero anon access).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Reconcile missing columns on existing operational tables
-- ----------------------------------------------------------------------------

ALTER TABLE public.bills
    ADD COLUMN IF NOT EXISTS installation_charge NUMERIC DEFAULT 0,
    ADD COLUMN IF NOT EXISTS installation_note TEXT,
    ADD COLUMN IF NOT EXISTS payment_method_id INTEGER,
    ADD COLUMN IF NOT EXISTS payment_ref TEXT,
    ADD COLUMN IF NOT EXISTS payment_status TEXT DEFAULT 'unverified';

ALTER TABLE public.ledgers
    ADD COLUMN IF NOT EXISTS store_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS payment_method VARCHAR(100);

ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS product_code TEXT,
    ADD COLUMN IF NOT EXISTS model_number TEXT,
    ADD COLUMN IF NOT EXISTS origin_type TEXT DEFAULT 'LOCAL',
    ADD COLUMN IF NOT EXISTS import_type_code TEXT,
    ADD COLUMN IF NOT EXISTS model_group_code TEXT,
    ADD COLUMN IF NOT EXISTS batch_code TEXT,
    ADD COLUMN IF NOT EXISTS serial_number INTEGER,
    ADD COLUMN IF NOT EXISTS supplier_ledger_id INTEGER REFERENCES public.ledgers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS imported_supplier_name TEXT,
    ADD COLUMN IF NOT EXISTS import_reference TEXT,
    ADD COLUMN IF NOT EXISTS import_country TEXT,
    ADD COLUMN IF NOT EXISTS image_gallery JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS specs JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS warehouse VARCHAR(255),
    ADD COLUMN IF NOT EXISTS last_modified TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_product_code
    ON public.products(product_code)
    WHERE product_code IS NOT NULL AND product_code <> '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_model_number
    ON public.products(model_number)
    WHERE model_number IS NOT NULL AND model_number <> '';

CREATE INDEX IF NOT EXISTS idx_products_quantity ON public.products(quantity);

-- Migration 094 parity: outbox idempotency key on make_orders
ALTER TABLE public.make_orders
    ADD COLUMN IF NOT EXISTS outbox_operation_id TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_make_orders_outbox_operation_id
    ON public.make_orders(outbox_operation_id)
    WHERE outbox_operation_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Create all 19 missing operational tables (TrueNAS-native, zero auth.users FK)
-- ----------------------------------------------------------------------------

-- 2a. Customer Addresses
CREATE TABLE IF NOT EXISTS public.customer_addresses (
    id SERIAL PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES public.billing_customers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    address TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customer_addresses_customer_id ON public.customer_addresses(customer_id);

-- 2b. Customer Payments (Ledger Compat 012 + 072)
CREATE TABLE IF NOT EXISTS public.customer_payments (
    id SERIAL PRIMARY KEY,
    customer_id INTEGER NOT NULL REFERENCES public.billing_customers(id) ON DELETE CASCADE,
    amount NUMERIC NOT NULL DEFAULT 0,
    payment_mode TEXT NOT NULL DEFAULT 'cash',
    reference TEXT,
    note TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    payment_type TEXT NOT NULL DEFAULT 'CREDIT',
    payment_method TEXT NOT NULL DEFAULT 'CASH'
);
CREATE INDEX IF NOT EXISTS idx_customer_payments_customer_id ON public.customer_payments(customer_id);

-- 2c. Exchange Orders & Items
CREATE TABLE IF NOT EXISTS public.exchange_orders (
    id SERIAL PRIMARY KEY,
    exchange_number TEXT UNIQUE NOT NULL,
    customer_id INTEGER REFERENCES public.billing_customers(id) ON DELETE SET NULL,
    original_bill_id INTEGER REFERENCES public.bills(id) ON DELETE SET NULL,
    total_return_value NUMERIC DEFAULT 0,
    total_new_value NUMERIC DEFAULT 0,
    difference_amount NUMERIC DEFAULT 0,
    status TEXT DEFAULT 'completed',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exchange_orders_customer_id ON public.exchange_orders(customer_id);

CREATE OR REPLACE FUNCTION public.generate_exchange_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    next_id INT;
    prefix TEXT := 'EXC-' || to_char(CURRENT_DATE, 'IYYY') || '-';
BEGIN
    IF NEW.exchange_number IS NULL OR NEW.exchange_number = '' THEN
        SELECT COUNT(*) + 1 INTO next_id
        FROM public.exchange_orders
        WHERE exchange_number LIKE prefix || '%';
        NEW.exchange_number := prefix || LPAD(next_id::TEXT, 5, '0');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_generate_exchange_number ON public.exchange_orders;
CREATE TRIGGER trg_generate_exchange_number
    BEFORE INSERT ON public.exchange_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.generate_exchange_number();

CREATE TABLE IF NOT EXISTS public.exchange_items (
    id SERIAL PRIMARY KEY,
    exchange_id INTEGER NOT NULL REFERENCES public.exchange_orders(id) ON DELETE CASCADE,
    item_type TEXT NOT NULL,
    product_id INTEGER REFERENCES public.products(id) ON DELETE SET NULL,
    product_name TEXT,
    sku TEXT,
    quantity NUMERIC DEFAULT 1,
    rate NUMERIC DEFAULT 0,
    amount NUMERIC DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_exchange_items_exchange_id ON public.exchange_items(exchange_id);

-- 2d. Internal Chat Tables
CREATE TABLE IF NOT EXISTS public.app_chat_messages (
    id SERIAL PRIMARY KEY,
    sender_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    message_type VARCHAR(50) DEFAULT 'text',
    file_name VARCHAR(255),
    is_read BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_participants ON public.app_chat_messages(sender_id, receiver_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON public.app_chat_messages(created_at DESC);

CREATE TABLE IF NOT EXISTS public.chat_typing_status (
    sender_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()) NOT NULL,
    PRIMARY KEY (sender_id, receiver_id)
);

-- 2e. Market Analysis & Product Price History
CREATE TABLE IF NOT EXISTS public.product_competitor_urls (
    id SERIAL PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    competitor_name TEXT NOT NULL,
    url TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_competitor_urls_product_id ON public.product_competitor_urls(product_id);

CREATE TABLE IF NOT EXISTS public.market_analysis_history (
    id SERIAL PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    competitor_name TEXT NOT NULL,
    competitor_price NUMERIC NOT NULL,
    competitor_features TEXT,
    ai_comparison_insights TEXT,
    recorded_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_market_analysis_product_id ON public.market_analysis_history(product_id);

CREATE TABLE IF NOT EXISTS public.product_price_history (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    product_id BIGINT REFERENCES public.products(id) ON DELETE CASCADE,
    old_purchase_price DECIMAL(10, 2),
    new_purchase_price DECIMAL(10, 2),
    old_selling_price DECIMAL(10, 2),
    new_selling_price DECIMAL(10, 2),
    changed_by TEXT,
    created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now())
);
CREATE INDEX IF NOT EXISTS idx_product_price_history_product_id ON public.product_price_history(product_id);

-- 2f. Purchase Requisitions Workflow Tables (TEXT actor columns: compatible with local IDs and UUIDs)
CREATE TABLE IF NOT EXISTS public.purchase_requisitions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requisition_number VARCHAR(50) UNIQUE NOT NULL,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    quantity_unit VARCHAR(50) NOT NULL DEFAULT 'piece',
    priority_level VARCHAR(20) NOT NULL DEFAULT 'MEDIUM' CHECK (priority_level IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
    status VARCHAR(50) NOT NULL DEFAULT 'DRAFT' CHECK (status IN (
        'DRAFT', 'PENDING_ESTIMATE', 'PENDING_AUDIT', 'PENDING_DIRECTOR',
        'APPROVED', 'PURCHASED', 'RECEIVED', 'COMPLETED', 'REJECTED'
    )),
    requisition_date TIMESTAMP NOT NULL DEFAULT NOW(),
    required_delivery_date DATE NOT NULL,
    warehouse_location VARCHAR(255),
    approval_status VARCHAR(50) CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
    approved_by TEXT,
    approval_date TIMESTAMP,
    approval_notes TEXT,
    purchased_by TEXT,
    purchase_date TIMESTAMP,
    received_date TIMESTAMP,
    completed_date TIMESTAMP,
    remarks TEXT,
    company_id INTEGER NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    created_by TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_by TEXT,
    deleted_at TIMESTAMP,
    store_head_notes TEXT,
    audit_status VARCHAR(20) DEFAULT 'PENDING' CHECK (audit_status IN ('PENDING', 'APPROVED', 'REJECTED')),
    audit_notes TEXT,
    audit_reviewed_at TIMESTAMP,
    audit_reviewed_by_name VARCHAR(255),
    director_status VARCHAR(20) DEFAULT 'PENDING' CHECK (director_status IN ('PENDING', 'APPROVED', 'REJECTED')),
    director_notes TEXT,
    director_reviewed_at TIMESTAMP,
    director_reviewed_by_name VARCHAR(255),
    estimated_price NUMERIC(12, 2),
    supplier_ledger_id INTEGER REFERENCES public.ledgers(id) ON DELETE SET NULL,
    purchase_invoice_id VARCHAR(255),
    purchased_quantity INTEGER,
    purchase_remarks TEXT,
    purchase_order_number VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_product_id ON public.purchase_requisitions(product_id);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_status ON public.purchase_requisitions(status);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_approval_status ON public.purchase_requisitions(approval_status);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_company_id ON public.purchase_requisitions(company_id);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_audit_status ON public.purchase_requisitions(audit_status);
CREATE INDEX IF NOT EXISTS idx_purchase_requisitions_director_status ON public.purchase_requisitions(director_status);

CREATE OR REPLACE FUNCTION public.generate_requisition_number()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    next_id INT;
    prefix TEXT := 'REQ-' || to_char(CURRENT_DATE, 'YYYYMMDD') || '-';
BEGIN
    IF NEW.requisition_number IS NULL OR NEW.requisition_number = '' THEN
        SELECT COUNT(*) + 1 INTO next_id
        FROM public.purchase_requisitions
        WHERE requisition_number LIKE prefix || '%';
        NEW.requisition_number := prefix || LPAD(next_id::TEXT, 4, '0');
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_generate_requisition_number ON public.purchase_requisitions;
CREATE TRIGGER trg_generate_requisition_number
    BEFORE INSERT ON public.purchase_requisitions
    FOR EACH ROW
    EXECUTE FUNCTION public.generate_requisition_number();

CREATE TABLE IF NOT EXISTS public.purchase_requisition_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requisition_id UUID NOT NULL REFERENCES public.purchase_requisitions(id) ON DELETE CASCADE,
    approval_level INTEGER NOT NULL DEFAULT 1,
    approver_id TEXT,
    status VARCHAR(50) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    approval_date TIMESTAMP,
    remarks TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_approvals_requisition_id ON public.purchase_requisition_approvals(requisition_id);

CREATE TABLE IF NOT EXISTS public.purchase_requisition_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requisition_id UUID NOT NULL REFERENCES public.purchase_requisitions(id) ON DELETE CASCADE,
    from_status VARCHAR(50),
    to_status VARCHAR(50) NOT NULL,
    action VARCHAR(80) NOT NULL,
    remarks TEXT,
    old_value JSONB,
    new_value JSONB,
    performed_by TEXT,
    performed_by_name VARCHAR(255) NOT NULL DEFAULT 'desktop-user',
    performed_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pr_history_requisition_id ON public.purchase_requisition_status_history(requisition_id);
CREATE INDEX IF NOT EXISTS idx_pr_history_performed_at ON public.purchase_requisition_status_history(performed_at);

CREATE TABLE IF NOT EXISTS public.supplier_settlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    supplier_ledger_id INTEGER NOT NULL REFERENCES public.ledgers(id) ON DELETE CASCADE,
    purchase_bill_id INTEGER REFERENCES public.purchase_bills(id) ON DELETE SET NULL,
    settlement_date TIMESTAMP NOT NULL DEFAULT NOW(),
    settlement_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
    payment_method VARCHAR(50),
    reference_number VARCHAR(100),
    settlement_status VARCHAR(20) NOT NULL DEFAULT 'POSTED' CHECK (settlement_status IN ('POSTED', 'PARTIAL', 'SETTLED', 'VOID')),
    remarks TEXT,
    company_id INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    created_by TEXT,
    created_by_name VARCHAR(255) NOT NULL DEFAULT 'desktop-user',
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_by TEXT,
    updated_by_name VARCHAR(255) NOT NULL DEFAULT 'desktop-user',
    deleted_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_supplier_settlements_supplier_ledger_id ON public.supplier_settlements(supplier_ledger_id);
CREATE INDEX IF NOT EXISTS idx_supplier_settlements_purchase_bill_id ON public.supplier_settlements(purchase_bill_id);

CREATE TABLE IF NOT EXISTS public.purchase_requisition_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requisition_id UUID NOT NULL REFERENCES public.purchase_requisitions(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL DEFAULT 1,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    quantity_unit VARCHAR(50) NOT NULL DEFAULT 'piece',
    remarks TEXT,
    company_id INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    purchased_quantity INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pr_items_requisition_id ON public.purchase_requisition_items(requisition_id);
CREATE INDEX IF NOT EXISTS idx_pr_items_product_id ON public.purchase_requisition_items(product_id);

CREATE TABLE IF NOT EXISTS public.purchase_requisition_quotes (
    id SERIAL PRIMARY KEY,
    requisition_id UUID NOT NULL REFERENCES public.purchase_requisitions(id) ON DELETE CASCADE,
    supplier_ledger_id INTEGER REFERENCES public.ledgers(id) ON DELETE SET NULL,
    estimated_price NUMERIC(14, 2) NOT NULL,
    remarks TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    created_by TEXT,
    product_id INTEGER REFERENCES public.products(id) ON DELETE SET NULL,
    unit_price NUMERIC(14, 2)
);
CREATE INDEX IF NOT EXISTS idx_purchase_requisition_quotes_requisition_id ON public.purchase_requisition_quotes(requisition_id);

-- 2g. Product Attributes & Attribute Values
CREATE TABLE IF NOT EXISTS public.product_attributes (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    input_type TEXT NOT NULL DEFAULT 'text' CHECK (input_type IN ('text', 'number', 'select', 'color')),
    options JSONB DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    unit TEXT
);

CREATE TABLE IF NOT EXISTS public.product_attribute_values (
    id SERIAL PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    attribute_id INTEGER NOT NULL REFERENCES public.product_attributes(id) ON DELETE CASCADE,
    value TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(product_id, attribute_id)
);
CREATE INDEX IF NOT EXISTS idx_product_attribute_values_product_id ON public.product_attribute_values(product_id);

-- 2h. Damaged Goods
CREATE TABLE IF NOT EXISTS public.damaged_goods (
    id SERIAL PRIMARY KEY,
    product_id INTEGER NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    source_requisition_id UUID REFERENCES public.purchase_requisitions(id) ON DELETE SET NULL,
    source_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source_type IN ('PURCHASE_RECEIPT', 'MANUAL')),
    quantity NUMERIC(14, 3) NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL DEFAULT 'DAMAGED' CHECK (status IN ('DAMAGED', 'IN_REPAIR', 'REPAIRED', 'WRITTEN_OFF')),
    damage_notes TEXT,
    repair_notes TEXT,
    write_off_notes TEXT,
    reported_by_name TEXT,
    repaired_by_name TEXT,
    written_off_by_name TEXT,
    reported_at TIMESTAMPTZ DEFAULT NOW(),
    repair_started_at TIMESTAMPTZ,
    repaired_at TIMESTAMPTZ,
    written_off_at TIMESTAMPTZ,
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_damaged_goods_product_id ON public.damaged_goods(product_id);
CREATE INDEX IF NOT EXISTS idx_damaged_goods_status ON public.damaged_goods(status);

-- 2i. Telemetry Error Reports
CREATE TABLE IF NOT EXISTS public.client_error_reports (
    id BIGSERIAL PRIMARY KEY,
    report_fingerprint VARCHAR(64) NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    app_version VARCHAR(50) NOT NULL,
    build_id VARCHAR(100),
    os_name VARCHAR(50),
    os_version VARCHAR(100),
    architecture VARCHAR(50),
    installation_id UUID NOT NULL,
    user_role VARCHAR(50),
    error_type VARCHAR(100) NOT NULL,
    error_message_sanitized TEXT NOT NULL,
    stack_trace_sanitized TEXT,
    source VARCHAR(50) NOT NULL DEFAULT 'unknown',
    severity VARCHAR(20) NOT NULL DEFAULT 'error',
    active_database VARCHAR(20),
    database_state VARCHAR(20),
    failover_reason TEXT,
    operation VARCHAR(100),
    duration_ms NUMERIC,
    retry_count INTEGER DEFAULT 0,
    app_uptime_seconds INTEGER,
    metadata JSONB DEFAULT '{}'::jsonb,
    occurrence_count INTEGER DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_client_error_reports_occurred_at ON public.client_error_reports(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_client_error_reports_fingerprint ON public.client_error_reports(report_fingerprint);

CREATE OR REPLACE FUNCTION public.prune_old_client_error_reports(
    default_retention_days INT DEFAULT 90,
    fatal_retention_days INT DEFAULT 180,
    info_retention_days INT DEFAULT 30
)
RETURNS TABLE (deleted_count BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    total_deleted BIGINT := 0;
    count_info BIGINT := 0;
    count_general BIGINT := 0;
    count_fatal BIGINT := 0;
BEGIN
    DELETE FROM public.client_error_reports
    WHERE severity IN ('info', 'warning')
      AND occurred_at < (NOW() - (info_retention_days || ' days')::INTERVAL);
    GET DIAGNOSTICS count_info = ROW_COUNT;

    DELETE FROM public.client_error_reports
    WHERE severity = 'error'
      AND occurred_at < (NOW() - (default_retention_days || ' days')::INTERVAL);
    GET DIAGNOSTICS count_general = ROW_COUNT;

    DELETE FROM public.client_error_reports
    WHERE severity = 'fatal'
      AND occurred_at < (NOW() - (fatal_retention_days || ' days')::INTERVAL);
    GET DIAGNOSTICS count_fatal = ROW_COUNT;

    total_deleted := count_info + count_general + count_fatal;
    RETURN QUERY SELECT total_deleted;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Migration 093 parity & Stock Quantity RPCs
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.inventory_decrement_operations (
    operation_id TEXT PRIMARY KEY,
    product_id BIGINT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    quantity_after INTEGER,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventory_decrement_operations_product
    ON public.inventory_decrement_operations(product_id);

CREATE OR REPLACE FUNCTION public.apply_inventory_decrement(
    p_operation_id TEXT,
    p_product_id BIGINT,
    p_quantity INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
    v_inserted_rows INTEGER;
    v_existing public.inventory_decrement_operations%ROWTYPE;
    v_current_quantity INTEGER;
    v_quantity_after INTEGER;
    v_request_role TEXT;
BEGIN
    v_request_role := COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', TRUE), ''),
        NULLIF(NULLIF(current_setting('request.jwt.claims', TRUE), '')::JSONB ->> 'role', ''),
        ''
    );

    IF v_request_role NOT IN ('authenticated', 'nas_authenticated', 'le_erp_runtime', 'service_role')
       AND current_user::text NOT IN ('admin', 'postgres', 'le_erp_runtime') THEN
        RAISE EXCEPTION 'Inventory decrement requires an authenticated application session.'
            USING ERRCODE = '42501';
    END IF;

    IF p_operation_id IS NULL OR BTRIM(p_operation_id) = '' OR LENGTH(p_operation_id) > 200 THEN
        RAISE EXCEPTION 'A valid inventory decrement operation ID is required.'
            USING ERRCODE = '22023';
    END IF;
    IF p_product_id IS NULL OR p_product_id <= 0 THEN
        RAISE EXCEPTION 'A positive product ID is required.'
            USING ERRCODE = '22023';
    END IF;
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'A positive integer decrement quantity is required.'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.inventory_decrement_operations (operation_id, product_id, quantity)
    VALUES (p_operation_id, p_product_id, p_quantity)
    ON CONFLICT (operation_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted_rows = ROW_COUNT;

    IF v_inserted_rows = 0 THEN
        SELECT *
          INTO v_existing
          FROM public.inventory_decrement_operations
         WHERE operation_id = p_operation_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Inventory decrement idempotency record could not be read.'
                USING ERRCODE = '40001';
        END IF;

        IF v_existing.product_id IS DISTINCT FROM p_product_id
           OR v_existing.quantity IS DISTINCT FROM p_quantity THEN
            RAISE EXCEPTION 'Inventory decrement idempotency key was reused with different parameters.'
                USING ERRCODE = '22023';
        END IF;

        RETURN jsonb_build_object(
            'success', TRUE,
            'already_applied', TRUE,
            'operation_id', p_operation_id,
            'product_id', p_product_id,
            'quantity_after', v_existing.quantity_after
        );
    END IF;

    SELECT quantity
      INTO v_current_quantity
      FROM public.products
     WHERE id = p_product_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Product % does not exist.', p_product_id
            USING ERRCODE = 'P0002';
    END IF;

    v_quantity_after := GREATEST(COALESCE(v_current_quantity, 0) - p_quantity, 0);

    UPDATE public.products
       SET quantity = v_quantity_after
     WHERE id = p_product_id;

    UPDATE public.inventory_decrement_operations
       SET quantity_after = v_quantity_after
     WHERE operation_id = p_operation_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'already_applied', FALSE,
        'operation_id', p_operation_id,
        'product_id', p_product_id,
        'quantity_after', v_quantity_after
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.increment_product_qty(p_id bigint, qty numeric)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    UPDATE public.products
       SET quantity = COALESCE(quantity, 0) + COALESCE(qty, 0)
     WHERE id = p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.decrement_product_qty(p_id bigint, qty numeric)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    UPDATE public.products
       SET quantity = GREATEST(COALESCE(quantity, 0) - COALESCE(qty, 0), 0)
     WHERE id = p_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. TrueNAS Broadcast Table (replaces Supabase Realtime broadcasts)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.system_broadcasts (
    id BIGSERIAL PRIMARY KEY,
    event TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_system_broadcasts_created_at ON public.system_broadcasts(created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Server-Verified Operator Session Validation RPC (for WP Publish / API)
-- ----------------------------------------------------------------------------
-- Replaces GET ${supabase_url}/auth/v1/user + public.users fallback in WordPress.
-- Validates opaque session tokens issued by 008's erp_authenticate_operator()
-- without exposing session hashes or user passwords.

CREATE OR REPLACE FUNCTION public.erp_validate_operator_session(p_session_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_token_hash text;
    v_session le_portal_private.erp_operator_sessions%ROWTYPE;
    v_user public.users%ROWTYPE;
    v_group jsonb;
BEGIN
    IF NULLIF(btrim(coalesce(p_session_token, '')), '') IS NULL THEN
        RETURN jsonb_build_object(
            'valid', false,
            'error_code', 'missing_session_token',
            'message', 'Operator session token is required.'
        );
    END IF;

    v_token_hash := encode(extensions.digest(btrim(p_session_token), 'sha256'), 'hex');

    SELECT s.*
      INTO v_session
      FROM le_portal_private.erp_operator_sessions AS s
     WHERE s.token_hash = v_token_hash
     LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'valid', false,
            'error_code', 'invalid_session',
            'message', 'Operator session token is invalid.'
        );
    END IF;

    IF v_session.revoked_at IS NOT NULL OR v_session.expires_at <= clock_timestamp() THEN
        RETURN jsonb_build_object(
            'valid', false,
            'error_code', 'expired_session',
            'message', 'Operator session has expired or been revoked.'
        );
    END IF;

    SELECT u.*
      INTO v_user
      FROM public.users AS u
     WHERE u.id = v_session.user_id
     LIMIT 1;

    IF NOT FOUND OR coalesce(v_user.is_active, 0) <> 1 THEN
        RETURN jsonb_build_object(
            'valid', false,
            'error_code', 'inactive_user',
            'message', 'Operator account is inactive or missing.'
        );
    END IF;

    SELECT jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'description', g.description,
        'permissions', g.permissions,
        'is_active', g.is_active
    )
      INTO v_group
      FROM public.user_groups AS g
     WHERE g.id = v_user.group_id;

    UPDATE le_portal_private.erp_operator_sessions
       SET last_seen_at = clock_timestamp()
     WHERE id = v_session.id;

    RETURN jsonb_build_object(
        'valid', true,
        'expires_at', v_session.expires_at,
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
$function$;

-- ----------------------------------------------------------------------------
-- 6. Seed missing permission_levels idempotently (preserve existing records)
-- ----------------------------------------------------------------------------

INSERT INTO public.permission_levels (feature_name, feature_key, description, approver_role, is_active)
VALUES
    ('Product Ledger Access', 'read_product_ledger', 'View full product ledger and purchase/supplier details.', 'manager', TRUE),
    ('Product Attribute Management', 'manage_product_attributes', 'Create and update product specification attributes.', 'admin', TRUE),
    ('Product Model Rule Management', 'manage_product_model_rules', 'Configure generated product model number rules.', 'admin', TRUE),
    ('Imported Product Creation', 'create_imported_products', 'Create imported products and import supplier records.', 'superadmin', TRUE),
    ('Product Information Editing', 'edit_product_information', 'Edit product master information and specifications.', 'manager', TRUE),
    ('Product Origin Management', 'manage_product_origins', 'Create and update product origin options used by product model rules.', 'admin', TRUE),
    ('Damaged Goods Access', 'read_damaged_goods', 'View damaged goods records and damaged stock report.', 'manager', TRUE),
    ('Damaged Goods Transfer', 'manage_damaged_goods', 'Transfer stock to damaged goods, move to repair, repair, or write off.', 'manager', TRUE),
    ('Purchase Requisition Alteration', 'alter_purchase_requisition', 'Admin/director can alter requisition product lines and quantities before purchase.', 'admin', TRUE)
ON CONFLICT (feature_key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 7. Least-privilege RLS & Role Grants for all newly added tables & RPCs
-- ----------------------------------------------------------------------------

DO $sec$
DECLARE
    tbl TEXT;
    rw_tables TEXT[] := ARRAY[
        'customer_addresses',
        'customer_payments',
        'exchange_orders',
        'exchange_items',
        'app_chat_messages',
        'chat_typing_status',
        'product_competitor_urls',
        'market_analysis_history',
        'product_price_history',
        'purchase_requisitions',
        'purchase_requisition_approvals',
        'purchase_requisition_status_history',
        'supplier_settlements',
        'purchase_requisition_items',
        'purchase_requisition_quotes',
        'product_attributes',
        'product_attribute_values',
        'damaged_goods',
        'client_error_reports',
        'system_broadcasts'
    ];
    p RECORD;
    seq_name TEXT;
    seq_list TEXT[] := ARRAY[
        'customer_addresses_id_seq',
        'customer_payments_id_seq',
        'exchange_orders_id_seq',
        'exchange_items_id_seq',
        'app_chat_messages_id_seq',
        'product_competitor_urls_id_seq',
        'market_analysis_history_id_seq',
        'product_price_history_id_seq',
        'purchase_requisition_quotes_id_seq',
        'product_attributes_id_seq',
        'product_attribute_values_id_seq',
        'damaged_goods_id_seq',
        'client_error_reports_id_seq',
        'system_broadcasts_id_seq'
    ];
BEGIN
    FOREACH tbl IN ARRAY rw_tables LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);

        FOR p IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = tbl
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', p.policyname, tbl);
        END LOOP;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM web_anon', tbl);
        END IF;

        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO nas_authenticated', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL TO nas_authenticated USING (true) WITH CHECK (true)',
                'nas_authenticated_all_' || tbl, tbl
            );
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_runtime') THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO le_erp_runtime', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL TO le_erp_runtime USING (true) WITH CHECK (true)',
                'le_erp_runtime_all_' || tbl, tbl
            );
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
            EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)',
                'service_role_all_' || tbl, tbl
            );
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_readonly') THEN
            EXECUTE format('GRANT SELECT ON TABLE public.%I TO le_erp_readonly', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR SELECT TO le_erp_readonly USING (true)',
                'le_erp_readonly_select_' || tbl, tbl
            );
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_backup') THEN
            EXECUTE format('GRANT SELECT ON TABLE public.%I TO le_erp_backup', tbl);
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR SELECT TO le_erp_backup USING (true)',
                'le_erp_backup_select_' || tbl, tbl
            );
        END IF;
    END LOOP;

    -- Lock inventory_decrement_operations to SECURITY DEFINER RPC + readonly/backup inspection
    ALTER TABLE public.inventory_decrement_operations ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.inventory_decrement_operations FROM PUBLIC;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE public.inventory_decrement_operations FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
        REVOKE ALL ON TABLE public.inventory_decrement_operations FROM web_anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        REVOKE ALL ON TABLE public.inventory_decrement_operations FROM nas_authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_backup') THEN
        GRANT SELECT ON TABLE public.inventory_decrement_operations TO le_erp_backup;
        DROP POLICY IF EXISTS le_erp_backup_select_inventory_decrement ON public.inventory_decrement_operations;
        CREATE POLICY le_erp_backup_select_inventory_decrement
            ON public.inventory_decrement_operations FOR SELECT TO le_erp_backup USING (true);
    END IF;

    -- Grant sequence permissions
    FOREACH seq_name IN ARRAY seq_list LOOP
        IF to_regclass('public.' || seq_name) IS NOT NULL THEN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO nas_authenticated', seq_name);
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_runtime') THEN
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO le_erp_runtime', seq_name);
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
                EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO service_role', seq_name);
            END IF;
        END IF;
    END LOOP;
END
$sec$;

-- Function execution grants
DO $fn_sec$
BEGIN
    REVOKE ALL ON FUNCTION public.apply_inventory_decrement(TEXT, BIGINT, INTEGER) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.increment_product_qty(BIGINT, NUMERIC) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.decrement_product_qty(BIGINT, NUMERIC) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.prune_old_client_error_reports(INT, INT, INT) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.erp_validate_operator_session(TEXT) FROM PUBLIC;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON FUNCTION public.apply_inventory_decrement(TEXT, BIGINT, INTEGER) FROM anon;
        REVOKE ALL ON FUNCTION public.increment_product_qty(BIGINT, NUMERIC) FROM anon;
        REVOKE ALL ON FUNCTION public.decrement_product_qty(BIGINT, NUMERIC) FROM anon;
        REVOKE ALL ON FUNCTION public.prune_old_client_error_reports(INT, INT, INT) FROM anon;
        REVOKE ALL ON FUNCTION public.erp_validate_operator_session(TEXT) FROM anon;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        GRANT EXECUTE ON FUNCTION public.apply_inventory_decrement(TEXT, BIGINT, INTEGER) TO nas_authenticated;
        GRANT EXECUTE ON FUNCTION public.increment_product_qty(BIGINT, NUMERIC) TO nas_authenticated;
        GRANT EXECUTE ON FUNCTION public.decrement_product_qty(BIGINT, NUMERIC) TO nas_authenticated;
        GRANT EXECUTE ON FUNCTION public.prune_old_client_error_reports(INT, INT, INT) TO nas_authenticated;
        GRANT EXECUTE ON FUNCTION public.erp_validate_operator_session(TEXT) TO nas_authenticated;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_erp_runtime') THEN
        GRANT EXECUTE ON FUNCTION public.apply_inventory_decrement(TEXT, BIGINT, INTEGER) TO le_erp_runtime;
        GRANT EXECUTE ON FUNCTION public.increment_product_qty(BIGINT, NUMERIC) TO le_erp_runtime;
        GRANT EXECUTE ON FUNCTION public.decrement_product_qty(BIGINT, NUMERIC) TO le_erp_runtime;
        GRANT EXECUTE ON FUNCTION public.prune_old_client_error_reports(INT, INT, INT) TO le_erp_runtime;
        GRANT EXECUTE ON FUNCTION public.erp_validate_operator_session(TEXT) TO le_erp_runtime;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        GRANT EXECUTE ON FUNCTION public.apply_inventory_decrement(TEXT, BIGINT, INTEGER) TO service_role;
        GRANT EXECUTE ON FUNCTION public.increment_product_qty(BIGINT, NUMERIC) TO service_role;
        GRANT EXECUTE ON FUNCTION public.decrement_product_qty(BIGINT, NUMERIC) TO service_role;
        GRANT EXECUTE ON FUNCTION public.prune_old_client_error_reports(INT, INT, INT) TO service_role;
        GRANT EXECUTE ON FUNCTION public.erp_validate_operator_session(TEXT) TO service_role;
    END IF;
END
$fn_sec$;

NOTIFY pgrst, 'reload schema';

COMMIT;
