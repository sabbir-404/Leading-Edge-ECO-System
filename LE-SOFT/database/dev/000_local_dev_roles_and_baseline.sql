-- ============================================================================
-- LE-SOFT Local Development Profile — Roles & Pre-069 Baseline Schema
-- ============================================================================
-- Local-only repeatable bootstrap executed BEFORE the real project migrations:
--   1. database/truenas/migrations/069..094
--   2. database/postgresql/migrations/007 -> 008 -> 009
--
-- NEVER applied to production TrueNAS. Contains zero production data or hashes.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ----------------------------------------------------------------------------
-- 1. PostgREST & TrueNAS Functional Roles (idempotent)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    PERFORM pg_advisory_xact_lock(690201014, 1);
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_anon') THEN
        CREATE ROLE web_anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_authenticated') THEN
        CREATE ROLE nas_authenticated NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_connection_service') THEN
        CREATE ROLE nas_connection_service NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nas_replicator') THEN
        CREATE ROLE nas_replicator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
        CREATE ROLE authenticator NOINHERIT LOGIN PASSWORD 'lesoft-local-dev-authenticator-only';
    ELSE
        ALTER ROLE authenticator NOINHERIT LOGIN PASSWORD 'lesoft-local-dev-authenticator-only';
    END IF;
END
$$;

GRANT web_anon TO authenticator;
GRANT nas_authenticated TO authenticator;

-- ----------------------------------------------------------------------------
-- 2. Core ERP & MAKE Pre-069 Baseline Tables (idempotent)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.companies (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    mailing_name TEXT,
    address TEXT,
    country TEXT,
    state TEXT,
    phone TEXT,
    email TEXT,
    financial_year_from TEXT,
    books_begin_from TEXT,
    base_currency_symbol TEXT DEFAULT '৳',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.groups (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    parent_group_id INTEGER REFERENCES public.groups(id),
    nature TEXT,
    company_id INTEGER REFERENCES public.companies(id)
);

CREATE TABLE IF NOT EXISTS public.ledgers (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    group_id INTEGER REFERENCES public.groups(id),
    opening_balance NUMERIC DEFAULT 0,
    opening_balance_type TEXT CHECK (opening_balance_type IN ('Dr', 'Cr')),
    mailing_name TEXT,
    address TEXT,
    phone TEXT,
    email TEXT,
    tax_reg_no TEXT,
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.voucher_types (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    category TEXT DEFAULT 'Journal',
    prefix TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.vouchers (
    id SERIAL PRIMARY KEY,
    voucher_type TEXT NOT NULL,
    voucher_number TEXT NOT NULL,
    date TEXT NOT NULL,
    narration TEXT,
    total_amount NUMERIC,
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.voucher_entries (
    id SERIAL PRIMARY KEY,
    voucher_id INTEGER REFERENCES public.vouchers(id) ON DELETE CASCADE,
    ledger_id INTEGER REFERENCES public.ledgers(id),
    amount NUMERIC NOT NULL,
    type TEXT CHECK (type IN ('Dr', 'Cr'))
);

CREATE TABLE IF NOT EXISTS public.units (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL,
    precision INTEGER DEFAULT 0,
    company_id INTEGER REFERENCES public.companies(id)
);

CREATE TABLE IF NOT EXISTS public.stock_groups (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id INTEGER REFERENCES public.stock_groups(id),
    company_id INTEGER REFERENCES public.companies(id)
);

CREATE TABLE IF NOT EXISTS public.stock_items (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    group_id INTEGER REFERENCES public.stock_groups(id),
    unit_id INTEGER REFERENCES public.units(id),
    opening_qty NUMERIC DEFAULT 0,
    opening_rate NUMERIC DEFAULT 0,
    opening_value NUMERIC DEFAULT 0,
    costing_method TEXT DEFAULT 'Avg Cost',
    company_id INTEGER REFERENCES public.companies(id)
);

CREATE TABLE IF NOT EXISTS public.godowns (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT,
    capacity NUMERIC,
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.products (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    sku TEXT,
    category TEXT,
    purchase_price NUMERIC DEFAULT 0,
    selling_price NUMERIC DEFAULT 0,
    tax_rate NUMERIC DEFAULT 0,
    hsn_code TEXT,
    description TEXT,
    image_path TEXT,
    quantity INTEGER DEFAULT 0,
    unit_id INTEGER REFERENCES public.units(id),
    stock_group_id INTEGER REFERENCES public.stock_groups(id),
    company_id INTEGER REFERENCES public.companies(id),
    is_deleted BOOLEAN DEFAULT FALSE,
    deletion_requested BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.purchase_bills (
    id SERIAL PRIMARY KEY,
    bill_number TEXT NOT NULL,
    bill_date TEXT NOT NULL,
    due_date TEXT,
    supplier_ledger_id INTEGER REFERENCES public.ledgers(id),
    narration TEXT,
    subtotal NUMERIC DEFAULT 0,
    tax_total NUMERIC DEFAULT 0,
    grand_total NUMERIC DEFAULT 0,
    status TEXT DEFAULT 'Pending',
    company_id INTEGER REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.purchase_bill_items (
    id SERIAL PRIMARY KEY,
    bill_id INTEGER NOT NULL REFERENCES public.purchase_bills(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES public.products(id),
    description TEXT,
    qty NUMERIC DEFAULT 0,
    rate NUMERIC DEFAULT 0,
    tax_rate NUMERIC DEFAULT 0,
    tax_amount NUMERIC DEFAULT 0,
    amount NUMERIC DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.user_groups (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    permissions JSONB DEFAULT '{}'::jsonb,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.users (
    id SERIAL PRIMARY KEY,
    auth_id UUID,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT,
    role TEXT DEFAULT 'operator',
    group_id INTEGER REFERENCES public.user_groups(id),
    email TEXT,
    phone TEXT,
    is_active INTEGER DEFAULT 1,
    is_online BOOLEAN DEFAULT FALSE,
    device_type TEXT,
    last_active_at TIMESTAMPTZ,
    force_logout BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.permission_levels (
    id SERIAL PRIMARY KEY,
    feature_name TEXT NOT NULL,
    feature_key TEXT NOT NULL UNIQUE,
    description TEXT,
    approver_role TEXT,
    approver_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    workflow_key TEXT,
    workflow_step INTEGER,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.permission_levels
    ADD COLUMN IF NOT EXISTS workflow_key TEXT,
    ADD COLUMN IF NOT EXISTS workflow_step INTEGER;

CREATE INDEX IF NOT EXISTS idx_permission_levels_workflow
    ON public.permission_levels(workflow_key, workflow_step);

CREATE TABLE IF NOT EXISTS public.notifications (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    message TEXT,
    sender_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    recipient_id INTEGER REFERENCES public.users(id) ON DELETE CASCADE,
    is_read BOOLEAN DEFAULT FALSE,
    route TEXT,
    action_path TEXT,
    action_label TEXT,
    notification_key TEXT,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.notifications
    ADD COLUMN IF NOT EXISTS notification_key TEXT;

CREATE TABLE IF NOT EXISTS public.hrm_employees (
    id SERIAL PRIMARY KEY,
    employee_code TEXT UNIQUE,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    department TEXT,
    designation TEXT,
    status TEXT DEFAULT 'Active',
    joining_date DATE,
    base_salary NUMERIC(14,2) DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.hrm_attendance (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.hrm_employees(id) ON DELETE CASCADE,
    attendance_date DATE NOT NULL,
    status TEXT DEFAULT 'Present',
    check_in TIMESTAMPTZ,
    check_out TIMESTAMPTZ,
    notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.hrm_leaves (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.hrm_employees(id) ON DELETE CASCADE,
    leave_type TEXT,
    start_date DATE,
    end_date DATE,
    status TEXT DEFAULT 'Pending',
    reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.hrm_holidays (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    holiday_date DATE NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.hrm_payroll (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.hrm_employees(id) ON DELETE CASCADE,
    pay_month TEXT NOT NULL,
    gross_salary NUMERIC(14,2) DEFAULT 0,
    deductions NUMERIC(14,2) DEFAULT 0,
    net_salary NUMERIC(14,2) DEFAULT 0,
    status TEXT DEFAULT 'Draft',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.billing_customers (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT UNIQUE,
    email TEXT,
    address TEXT,
    total_bills INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bills (
    id SERIAL PRIMARY KEY,
    invoice_number TEXT UNIQUE NOT NULL,
    customer_id INTEGER REFERENCES public.billing_customers(id),
    billed_by TEXT,
    subtotal NUMERIC DEFAULT 0,
    discount_total NUMERIC DEFAULT 0,
    grand_total NUMERIC DEFAULT 0,
    platform TEXT DEFAULT 'POS',
    is_altered BOOLEAN DEFAULT FALSE,
    company_id INTEGER DEFAULT 1 REFERENCES public.companies(id),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.bill_items (
    id SERIAL PRIMARY KEY,
    bill_id INTEGER NOT NULL REFERENCES public.bills(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES public.products(id),
    product_name TEXT,
    sku TEXT,
    quantity NUMERIC DEFAULT 1,
    mrp NUMERIC DEFAULT 0,
    discount_pct NUMERIC DEFAULT 0,
    discount_amt NUMERIC DEFAULT 0,
    price NUMERIC DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.bill_audit (
    id SERIAL PRIMARY KEY,
    bill_id INTEGER NOT NULL REFERENCES public.bills(id),
    field_changed TEXT,
    old_value TEXT,
    new_value TEXT,
    staged_data TEXT,
    alter_reason TEXT,
    alter_status TEXT DEFAULT 'approved',
    reviewed_by TEXT,
    reviewed_at TEXT,
    changed_by TEXT,
    changed_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_audit_log (
    id SERIAL PRIMARY KEY,
    module TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT,
    entity_id TEXT,
    description TEXT,
    old_value TEXT,
    new_value TEXT,
    performed_by TEXT NOT NULL,
    performed_at TIMESTAMPTZ DEFAULT NOW(),
    ip_address TEXT
);

CREATE TABLE IF NOT EXISTS public.bill_shipping (
    id SERIAL PRIMARY KEY,
    bill_id INTEGER UNIQUE REFERENCES public.bills(id),
    ship_to_name TEXT NOT NULL,
    ship_to_address TEXT,
    ship_to_phone TEXT,
    ship_from_name TEXT,
    ship_from_address TEXT,
    shipping_charge NUMERIC DEFAULT 0,
    status TEXT DEFAULT 'pending_payment',
    packaging_image_path TEXT,
    delivery_note TEXT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.shipping_status_log (
    id SERIAL PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES public.bill_shipping(id) ON DELETE CASCADE,
    bill_id INTEGER REFERENCES public.bills(id),
    status TEXT NOT NULL,
    note TEXT,
    image_path TEXT,
    updated_by TEXT NOT NULL,
    updated_by_role TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.internal_messages (
    id SERIAL PRIMARY KEY,
    sender_id INTEGER NOT NULL REFERENCES public.users(id),
    receiver_id INTEGER REFERENCES public.users(id),
    message_type TEXT DEFAULT 'text',
    content TEXT,
    file_name TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_emails (
    id SERIAL PRIMARY KEY,
    sender_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    recipient TEXT,
    subject TEXT,
    body TEXT,
    status TEXT DEFAULT 'sent',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.device_sessions (
    id SERIAL PRIMARY KEY,
    device_id TEXT NOT NULL UNIQUE,
    device_name TEXT,
    ip_address TEXT,
    platform TEXT,
    app_version TEXT,
    last_seen TIMESTAMPTZ DEFAULT NOW(),
    first_seen TIMESTAMPTZ DEFAULT NOW(),
    is_backup_node BOOLEAN DEFAULT FALSE,
    username TEXT
);

CREATE TABLE IF NOT EXISTS public.app_license (
    id SERIAL PRIMARY KEY,
    license_key TEXT,
    bound_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.nas_client_registry (
    id SERIAL PRIMARY KEY,
    installation_id TEXT NOT NULL UNIQUE,
    session_secret TEXT,
    app_version TEXT,
    session_status TEXT DEFAULT 'active',
    connection_state TEXT DEFAULT 'connected',
    last_heartbeat_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.quotations (
    id BIGSERIAL PRIMARY KEY,
    quote_number TEXT NOT NULL DEFAULT '',
    quote_date DATE NOT NULL DEFAULT CURRENT_DATE,
    valid_until DATE,
    valid_days INTEGER DEFAULT 5,
    customer_id INTEGER REFERENCES public.billing_customers(id) ON DELETE SET NULL,
    company_name TEXT,
    customer_name TEXT,
    customer_address TEXT,
    customer_mobile TEXT,
    customer_email TEXT,
    concerned_name TEXT,
    concerned_phone TEXT,
    concerned_email TEXT,
    fitting_charge NUMERIC DEFAULT 0,
    delivery_charge NUMERIC DEFAULT 0,
    discount NUMERIC DEFAULT 0,
    discount_type TEXT DEFAULT 'fixed',
    discount_value NUMERIC DEFAULT 0,
    advance_type TEXT DEFAULT 'percent',
    advance_value NUMERIC DEFAULT 80,
    grand_total NUMERIC DEFAULT 0,
    prepared_by TEXT,
    prepared_by_role TEXT,
    created_by_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    updated_by_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    source TEXT DEFAULT 'desktop',
    display_settings JSONB DEFAULT '{}'::jsonb,
    terms_json JSONB,
    notes TEXT,
    status TEXT DEFAULT 'Draft',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.quotation_items (
    id BIGSERIAL PRIMARY KEY,
    quotation_id BIGINT NOT NULL REFERENCES public.quotations(id) ON DELETE CASCADE,
    sl_no INTEGER NOT NULL DEFAULT 1,
    image_path TEXT,
    item_name TEXT,
    specification TEXT,
    unit TEXT DEFAULT 'pcs',
    quantity NUMERIC DEFAULT 1,
    rate NUMERIC DEFAULT 0,
    amount NUMERIC GENERATED ALWAYS AS (COALESCE(quantity, 0) * COALESCE(rate, 0)) STORED,
    product_id BIGINT,
    product_source TEXT
);

CREATE TABLE IF NOT EXISTS public.crm_customers (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    address TEXT,
    crm_state TEXT DEFAULT 'Lead',
    notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.crm_tracking (
    id SERIAL PRIMARY KEY,
    customer_id INTEGER REFERENCES public.crm_customers(id) ON DELETE CASCADE,
    action_type TEXT,
    notes TEXT,
    performed_by TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employees (
    id SERIAL PRIMARY KEY,
    employee_code TEXT UNIQUE,
    full_name TEXT NOT NULL,
    designation TEXT,
    department TEXT,
    phone TEXT,
    email TEXT,
    base_salary NUMERIC DEFAULT 0,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.attendance (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.employees(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    check_in TEXT,
    check_out TEXT,
    status TEXT DEFAULT 'Present',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.leaves (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.employees(id) ON DELETE CASCADE,
    from_date TEXT,
    to_date TEXT,
    reason TEXT,
    status TEXT DEFAULT 'Pending',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.holidays (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    date TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payroll (
    id SERIAL PRIMARY KEY,
    employee_id INTEGER REFERENCES public.employees(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    base_salary NUMERIC DEFAULT 0,
    bonus NUMERIC DEFAULT 0,
    deductions NUMERIC DEFAULT 0,
    net_salary NUMERIC DEFAULT 0,
    status TEXT DEFAULT 'Pending',
    paid_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.settings (
    id SERIAL PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    value TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- MAKE Module Pre-069 Baseline Tables
CREATE TABLE IF NOT EXISTS public.make_product_categories (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    code TEXT,
    description TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_products (
    id BIGSERIAL PRIMARY KEY,
    product_code TEXT UNIQUE,
    product_name TEXT NOT NULL,
    category TEXT,
    category_id BIGINT REFERENCES public.make_product_categories(id) ON DELETE SET NULL,
    description TEXT,
    main_image TEXT,
    cost_price NUMERIC DEFAULT 0,
    sale_price NUMERIC DEFAULT 0,
    max_discount_type TEXT DEFAULT 'percent',
    max_discount_value NUMERIC,
    is_active BOOLEAN DEFAULT TRUE,
    created_by TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_product_specifications (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT REFERENCES public.make_products(id) ON DELETE CASCADE,
    spec_code TEXT,
    spec_name TEXT NOT NULL,
    spec_details TEXT,
    image_url TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_product_sizes (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT REFERENCES public.make_products(id) ON DELETE CASCADE,
    spec_id BIGINT REFERENCES public.make_product_specifications(id) ON DELETE SET NULL,
    size_label TEXT NOT NULL,
    length NUMERIC,
    width NUMERIC,
    height NUMERIC,
    diameter NUMERIC,
    unit TEXT DEFAULT 'mm',
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_product_colors (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT REFERENCES public.make_products(id) ON DELETE CASCADE,
    spec_id BIGINT REFERENCES public.make_product_specifications(id) ON DELETE SET NULL,
    color_name TEXT NOT NULL,
    color_code TEXT,
    image_url TEXT,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_product_images (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES public.make_products(id) ON DELETE CASCADE,
    spec_id BIGINT REFERENCES public.make_product_specifications(id) ON DELETE SET NULL,
    color_id BIGINT REFERENCES public.make_product_colors(id) ON DELETE SET NULL,
    image_url TEXT NOT NULL,
    is_primary BOOLEAN DEFAULT FALSE,
    sort_order INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.make_product_specification_links (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES public.make_products(id) ON DELETE CASCADE,
    spec_id BIGINT NOT NULL REFERENCES public.make_product_specifications(id) ON DELETE CASCADE,
    UNIQUE (product_id, spec_id)
);

CREATE TABLE IF NOT EXISTS public.make_product_size_links (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES public.make_products(id) ON DELETE CASCADE,
    size_id BIGINT NOT NULL REFERENCES public.make_product_sizes(id) ON DELETE CASCADE,
    UNIQUE (product_id, size_id)
);

CREATE TABLE IF NOT EXISTS public.make_product_color_links (
    id BIGSERIAL PRIMARY KEY,
    product_id BIGINT NOT NULL REFERENCES public.make_products(id) ON DELETE CASCADE,
    color_id BIGINT NOT NULL REFERENCES public.make_product_colors(id) ON DELETE CASCADE,
    UNIQUE (product_id, color_id)
);

CREATE TABLE IF NOT EXISTS public.make_orders (
    id BIGSERIAL PRIMARY KEY,
    order_number TEXT UNIQUE,
    bill_id INTEGER REFERENCES public.bills(id) ON DELETE SET NULL,
    bill_item_id INTEGER REFERENCES public.bill_items(id) ON DELETE SET NULL,
    customer_id INTEGER REFERENCES public.billing_customers(id) ON DELETE SET NULL,
    salesman_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    furniture_name TEXT NOT NULL,
    description TEXT,
    quantity INTEGER DEFAULT 1,
    designer_name TEXT DEFAULT 'Unassigned',
    customer_name TEXT,
    customer_phone TEXT,
    customer_email TEXT,
    shipping_address TEXT,
    delivery_address TEXT,
    delivery_city TEXT,
    location_landmark TEXT,
    receiver_name TEXT,
    receiver_phone TEXT,
    status TEXT DEFAULT 'Placed',
    current_stage TEXT DEFAULT 'Order Placed',
    approval_status TEXT DEFAULT 'pending',
    approved_version INT,
    approved_by VARCHAR(100),
    approved_at TIMESTAMPTZ,
    salesperson_wp_id BIGINT,
    salesperson_name VARCHAR(100),
    rejection_reason TEXT,
    special_instructions TEXT,
    is_approved BOOLEAN DEFAULT FALSE,
    admin_approval_status TEXT DEFAULT 'none',
    admin_approval_requested_by TEXT,
    admin_approval_requested_at TIMESTAMPTZ,
    admin_approval_decision_by TEXT,
    admin_approval_decision_at TIMESTAMPTZ,
    admin_approval_notes TEXT,
    priority TEXT DEFAULT 'Normal',
    cost_price NUMERIC DEFAULT 0,
    sale_price NUMERIC DEFAULT 0,
    custom_price NUMERIC,
    discount_type TEXT,
    discount_value NUMERIC,
    discount_amount NUMERIC DEFAULT 0,
    final_price NUMERIC DEFAULT 0,
    money_received NUMERIC DEFAULT 0,
    amount_due NUMERIC DEFAULT 0,
    payment_status TEXT DEFAULT 'unpaid',
    production_hold BOOLEAN DEFAULT FALSE,
    hold_reason TEXT,
    custom_details JSONB DEFAULT '{}'::jsonb,
    current_version INTEGER DEFAULT 1,
    delivery_date TEXT,
    target_delivery_date TEXT,
    requested_delivery_date TEXT,
    attachment_url TEXT,
    total_price NUMERIC DEFAULT 0,
    invoice_attachment_urls JSONB DEFAULT '[]'::jsonb,
    pdf_urls TEXT[] DEFAULT '{}'::text[],
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.make_orders
    ADD COLUMN IF NOT EXISTS attachment_url TEXT,
    ADD COLUMN IF NOT EXISTS total_price NUMERIC DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.make_order_items (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    product_id BIGINT REFERENCES public.make_products(id) ON DELETE SET NULL,
    product_name TEXT,
    spec_id BIGINT REFERENCES public.make_product_specifications(id) ON DELETE SET NULL,
    spec_name TEXT,
    spec_details TEXT,
    size_id BIGINT REFERENCES public.make_product_sizes(id) ON DELETE SET NULL,
    size_label TEXT,
    dimensions_text TEXT,
    custom_size TEXT,
    custom_dimensions TEXT,
    color_id BIGINT REFERENCES public.make_product_colors(id) ON DELETE SET NULL,
    color_name TEXT,
    quantity INTEGER DEFAULT 1,
    item_cost_price NUMERIC,
    item_sale_price NUMERIC,
    discount_type TEXT,
    discount_value NUMERIC,
    discount_amount NUMERIC DEFAULT 0,
    final_item_price NUMERIC,
    max_discount_type TEXT,
    max_discount_value NUMERIC,
    is_customized BOOLEAN DEFAULT FALSE,
    salesperson_note TEXT,
    technical_drawing_url TEXT,
    pdf_urls JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_order_updates (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    stage TEXT,
    note TEXT,
    photo_url TEXT,
    photo_urls JSONB DEFAULT '[]'::jsonb,
    actor_name TEXT,
    actor_role TEXT,
    updated_by TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.make_order_updates
    ADD COLUMN IF NOT EXISTS actor_name TEXT,
    ADD COLUMN IF NOT EXISTS actor_role TEXT;

CREATE TABLE IF NOT EXISTS public.make_order_versions (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL DEFAULT 1,
    snapshot JSONB DEFAULT '{}'::jsonb,
    status TEXT DEFAULT 'pending',
    created_by TEXT,
    user_role TEXT,
    change_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_order_alteration_log (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    altered_by TEXT,
    user_role TEXT,
    field_name TEXT,
    field_changed TEXT,
    old_value TEXT,
    new_value TEXT,
    reason TEXT,
    changed_by TEXT,
    altered_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_order_parts (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    part_name TEXT NOT NULL,
    material TEXT,
    dimensions TEXT,
    length TEXT,
    width TEXT,
    height TEXT,
    notes TEXT,
    sort_order INTEGER DEFAULT 0,
    quantity INTEGER DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.make_order_parts
    ADD COLUMN IF NOT EXISTS length TEXT,
    ADD COLUMN IF NOT EXISTS width TEXT,
    ADD COLUMN IF NOT EXISTS height TEXT,
    ADD COLUMN IF NOT EXISTS notes TEXT,
    ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.make_order_approvals (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    version_number INT NOT NULL,
    action VARCHAR(50) NOT NULL,
    acted_by VARCHAR(100) NOT NULL,
    user_role VARCHAR(50) NOT NULL,
    notes_or_reason TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.make_order_payments (
    id BIGSERIAL PRIMARY KEY,
    order_id BIGINT NOT NULL REFERENCES public.make_orders(id) ON DELETE CASCADE,
    amount NUMERIC NOT NULL DEFAULT 0,
    payment_method TEXT DEFAULT 'cash',
    payment_ref TEXT,
    reference TEXT,
    notes TEXT,
    received_by TEXT,
    paid_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);
