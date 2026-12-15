-- ============================================================================
-- LE-SOFT Local Development Profile — Deterministic Synthetic Seed Fixtures
-- ============================================================================
-- LOCAL DEVELOPMENT ONLY.
-- Contains strictly synthetic fixtures (zero production accounts, zero
-- production customer data, zero production password hashes).
-- Passwords are hashed dynamically inside PostgreSQL via pgcrypto bcrypt
-- (le_portal_private.erp_hash_password) so erp_authenticate_operator runs
-- against the exact production verification path.
-- ============================================================================

BEGIN;

-- 1. Synthetic Development Company
INSERT INTO public.companies (name, mailing_name, address, country, base_currency_symbol)
SELECT 'Leading Edge Local Dev', 'Leading Edge Dev', 'Dhaka Local Sandbox', 'Bangladesh', '৳'
WHERE NOT EXISTS (SELECT 1 FROM public.companies WHERE name = 'Leading Edge Local Dev');

-- 2. Baseline Accounting Groups
INSERT INTO public.groups (name, parent_group_id, nature, company_id)
SELECT v.name, NULL, v.nature, (SELECT id FROM public.companies ORDER BY id LIMIT 1)
FROM (VALUES
    ('Capital Account', 'Liabilities'),
    ('Current Assets', 'Assets'),
    ('Current Liabilities', 'Liabilities'),
    ('Fixed Assets', 'Assets'),
    ('Direct Expenses', 'Expenses'),
    ('Indirect Expenses', 'Expenses'),
    ('Sales Accounts', 'Income'),
    ('Purchase Accounts', 'Expenses')
) AS v(name, nature)
WHERE NOT EXISTS (SELECT 1 FROM public.groups g WHERE g.name = v.name);

INSERT INTO public.groups (name, parent_group_id, nature, company_id)
SELECT v.name,
       (SELECT id FROM public.groups WHERE name = v.parent_name LIMIT 1),
       v.nature,
       (SELECT id FROM public.companies ORDER BY id LIMIT 1)
FROM (VALUES
    ('Cash-in-hand', 'Current Assets', 'Assets'),
    ('Bank Accounts', 'Current Assets', 'Assets'),
    ('Sundry Debtors', 'Current Assets', 'Assets'),
    ('Sundry Creditors', 'Current Liabilities', 'Liabilities')
) AS v(name, parent_name, nature)
WHERE NOT EXISTS (SELECT 1 FROM public.groups g WHERE g.name = v.name);

-- 3. Synthetic User Groups
INSERT INTO public.user_groups (name, description, permissions, is_active) VALUES
(
    'Dev Superadmin Group',
    'Synthetic local development full-privilege superadmin group',
    '{"all":true,"masters":true,"vouchers":true,"inventory":true,"billing":true,"quotations":true,"make":true,"shipping":true,"hrm":true,"crm":true,"users":true,"settings":true,"website":true,"reports":true,"can_approve_make_order":true,"can_edit_cost_price":true,"can_edit_sale_price":true}'::jsonb,
    TRUE
),
(
    'Dev Admin Group',
    'Synthetic local development full-access administrator group',
    '{"masters":true,"vouchers":true,"inventory":true,"billing":true,"quotations":true,"make":true,"shipping":true,"hrm":true,"crm":true,"users":true,"settings":true,"website":true,"reports":true,"can_approve_make_order":true,"can_edit_cost_price":true,"can_edit_sale_price":true}'::jsonb,
    TRUE
),
(
    'Dev Sales Group',
    'Synthetic local development salesperson group (no admin/cost permissions)',
    '{"masters":false,"vouchers":false,"inventory":true,"billing":true,"quotations":true,"make":true,"shipping":false,"hrm":false,"crm":true,"users":false,"settings":false,"website":false,"reports":false,"can_approve_make_order":false,"can_edit_cost_price":false,"can_edit_sale_price":false}'::jsonb,
    TRUE
),
(
    'Dev Designer Group',
    'Synthetic local development MAKE furniture designer group',
    '{"make":true,"read_make":true,"write_make":true,"write_make_catalog":true,"set_make_cost_price":true,"set_make_sale_price":true,"alter_make":true}'::jsonb,
    TRUE
),
(
    'Dev Factory Group',
    'Synthetic local development MAKE factory production manager group',
    '{"make":true,"read_make":true,"make_production":true,"update_make_production_stage":true}'::jsonb,
    TRUE
),
(
    'Dev Auditor Group',
    'Synthetic local development read-only MAKE auditor group',
    '{"make":true,"read_make":true,"make_view":true,"write_make":false,"alter_make":false}'::jsonb,
    TRUE
)
ON CONFLICT (name) DO NOTHING;

-- 4. Synthetic Development Users (local-only fixture credentials hashed via bcrypt)
--    Test credentials (local Docker dev DB ONLY — never used in staging/production):
--      Active admin:    dev_admin    / DevLocalAdmin!2026
--      Active sales 1:  dev_sales    / DevLocalSales!2026
--      Active sales 2:  dev_sales2   / DevLocalSales2!2026
--      Active designer: dev_designer / DevLocalDesigner!2026
--      Active factory:  dev_factory  / DevLocalFactory!2026
--      Active auditor:  dev_auditor  / DevLocalAuditor!2026
--      Inactive user:   dev_inactive / DevLocalInactive!2026
INSERT INTO public.users (username, password_hash, full_name, role, group_id, email, is_active, force_logout)
VALUES
(
    'dev_admin',
    le_portal_private.erp_hash_password('DevLocalAdmin!2026'),
    'Local Dev Administrator',
    'admin',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Admin Group' LIMIT 1),
    'dev_admin@localhost.invalid',
    1,
    FALSE
),
(
    'dev_sales',
    le_portal_private.erp_hash_password('DevLocalSales!2026'),
    'Local Dev Salesperson',
    'salesman',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Sales Group' LIMIT 1),
    'dev_sales@localhost.invalid',
    1,
    FALSE
),
(
    'dev_sales2',
    le_portal_private.erp_hash_password('DevLocalSales2!2026'),
    'Local Dev Salesperson Two',
    'salesperson',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Sales Group' LIMIT 1),
    'dev_sales2@localhost.invalid',
    1,
    FALSE
),
(
    'dev_designer',
    le_portal_private.erp_hash_password('DevLocalDesigner!2026'),
    'Local Dev Designer',
    'furniture_designer',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Designer Group' LIMIT 1),
    'dev_designer@localhost.invalid',
    1,
    FALSE
),
(
    'dev_factory',
    le_portal_private.erp_hash_password('DevLocalFactory!2026'),
    'Local Dev Factory Manager',
    'factory_manager',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Factory Group' LIMIT 1),
    'dev_factory@localhost.invalid',
    1,
    FALSE
),
(
    'dev_auditor',
    le_portal_private.erp_hash_password('DevLocalAuditor!2026'),
    'Local Dev Auditor',
    'make_auditor',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Auditor Group' LIMIT 1),
    'dev_auditor@localhost.invalid',
    1,
    FALSE
),
(
    'dev_inactive',
    le_portal_private.erp_hash_password('DevLocalInactive!2026'),
    'Local Dev Inactive Account',
    'operator',
    (SELECT id FROM public.user_groups WHERE name = 'Dev Sales Group' LIMIT 1),
    'dev_inactive@localhost.invalid',
    0,
    FALSE
)
ON CONFLICT (username) DO NOTHING;

-- 5. Synthetic Sample Inventory & MAKE Catalog Records
INSERT INTO public.units (name, symbol, precision, company_id)
SELECT 'Pieces', 'Pcs', 0, (SELECT id FROM public.companies ORDER BY id LIMIT 1)
WHERE NOT EXISTS (SELECT 1 FROM public.units WHERE symbol = 'Pcs');

INSERT INTO public.stock_groups (name, parent_id, company_id)
SELECT 'Office Furniture', NULL, (SELECT id FROM public.companies ORDER BY id LIMIT 1)
WHERE NOT EXISTS (SELECT 1 FROM public.stock_groups WHERE name = 'Office Furniture');

INSERT INTO public.products (name, sku, category, purchase_price, selling_price, quantity, unit_id, stock_group_id, company_id)
SELECT
    'Dev Sample Workstation Desk',
    'DEV-DESK-001',
    'Workstations',
    12000,
    18500,
    25,
    (SELECT id FROM public.units WHERE symbol = 'Pcs' LIMIT 1),
    (SELECT id FROM public.stock_groups WHERE name = 'Office Furniture' LIMIT 1),
    (SELECT id FROM public.companies ORDER BY id LIMIT 1)
WHERE NOT EXISTS (SELECT 1 FROM public.products WHERE sku = 'DEV-DESK-001');

INSERT INTO public.make_product_categories (name, code, description, is_active)
VALUES ('Dev Executive Desk', 'DEV-EXEC', 'Synthetic local dev category', TRUE)
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.make_products (product_code, product_name, category, category_id, cost_price, sale_price, max_discount_type, max_discount_value, is_active, created_by)
SELECT
    'DEV-MAKE-001',
    'Dev Synthetic Executive Table',
    'Dev Executive Desk',
    (SELECT id FROM public.make_product_categories WHERE name = 'Dev Executive Desk' LIMIT 1),
    15000,
    22500,
    'percent',
    10,
    TRUE,
    'Local Dev Administrator'
WHERE NOT EXISTS (SELECT 1 FROM public.make_products WHERE product_code = 'DEV-MAKE-001');

INSERT INTO public.make_products (product_code, product_name, category, category_id, cost_price, sale_price, is_active, created_by)
SELECT
    'DEV-2205',
    'Dev Synthetic Unpriced Frame 50-4772',
    'Dev Executive Desk',
    (SELECT id FROM public.make_product_categories WHERE name = 'Dev Executive Desk' LIMIT 1),
    NULL,
    NULL,
    TRUE,
    'Local Dev Administrator'
WHERE NOT EXISTS (SELECT 1 FROM public.make_products WHERE product_code = 'DEV-2205');

INSERT INTO public.make_products (product_code, product_name, category, category_id, cost_price, sale_price, is_active, created_by)
SELECT
    '2331',
    'Dev Synthetic Quarantined Frame 50-4773 (2331)',
    'Dev Executive Desk',
    (SELECT id FROM public.make_product_categories WHERE name = 'Dev Executive Desk' LIMIT 1),
    NULL,
    14670,
    TRUE,
    'Local Dev Administrator'
WHERE NOT EXISTS (SELECT 1 FROM public.make_products WHERE product_code = '2331');

INSERT INTO public.make_product_specifications (product_id, spec_code, spec_name, spec_details, is_active)
SELECT NULL, 'DEV-SPEC-18MM', '18mm Melamine + MS Frame', 'Synthetic local dev specification', TRUE
WHERE NOT EXISTS (SELECT 1 FROM public.make_product_specifications WHERE spec_code = 'DEV-SPEC-18MM');

INSERT INTO public.make_product_sizes (product_id, size_label, length, width, height, unit, is_active)
SELECT NULL, '1200 x 600 x 750 mm', 1200, 600, 750, 'mm', TRUE
WHERE NOT EXISTS (SELECT 1 FROM public.make_product_sizes WHERE size_label = '1200 x 600 x 750 mm');

INSERT INTO public.make_product_colors (product_id, color_name, color_code, is_active)
SELECT NULL, 'Matte Black', '#111827', TRUE
WHERE NOT EXISTS (SELECT 1 FROM public.make_product_colors WHERE color_name = 'Matte Black');

INSERT INTO public.make_product_colors (product_id, color_name, color_code, is_active)
SELECT NULL, 'Unlinked Walnut', '#78350F', TRUE
WHERE NOT EXISTS (SELECT 1 FROM public.make_product_colors WHERE color_name = 'Unlinked Walnut');

INSERT INTO public.make_product_specification_links (product_id, spec_id)
SELECT p.id, s.id
FROM public.make_products p, public.make_product_specifications s
WHERE p.product_code = 'DEV-MAKE-001' AND s.spec_code = 'DEV-SPEC-18MM'
ON CONFLICT (product_id, spec_id) DO NOTHING;

INSERT INTO public.make_product_size_links (product_id, size_id)
SELECT p.id, z.id
FROM public.make_products p, public.make_product_sizes z
WHERE p.product_code = 'DEV-MAKE-001' AND z.size_label = '1200 x 600 x 750 mm'
ON CONFLICT (product_id, size_id) DO NOTHING;

INSERT INTO public.make_product_color_links (product_id, color_id)
SELECT p.id, c.id
FROM public.make_products p, public.make_product_colors c
WHERE p.product_code = 'DEV-MAKE-001' AND c.color_name = 'Matte Black'
ON CONFLICT (product_id, color_id) DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';
