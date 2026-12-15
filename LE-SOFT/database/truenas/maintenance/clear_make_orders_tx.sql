-- ============================================================================
-- LE-SOFT Maintenance Script: Transactional MAKE Order History Cleanup
-- ============================================================================
-- Clears historical MAKE order transactions and strictly order-linked records
-- in dependency order while preserving ALL master catalogs, inventory, BOMs,
-- billing invoices, customers, suppliers, users, groups, permission levels,
-- quotations, and unrelated system notifications/audit history.
--
-- NEVER uses TRUNCATE on shared tables.
-- Aborts and rolls back automatically if any preserved master table count changes.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE _cleanup_preserved_counts (
    table_name TEXT PRIMARY KEY,
    before_count BIGINT NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
    tbl TEXT;
    cnt BIGINT;
    preserved_tables TEXT[] := ARRAY[
        'make_products',
        'make_product_categories',
        'make_product_category_links',
        'make_product_colors',
        'make_product_color_links',
        'make_product_sizes',
        'make_product_size_links',
        'make_product_specifications',
        'make_product_specification_links',
        'make_product_images',
        'make_costing_requests',
        'make_costing_request_items',
        'bom',
        'bom_items',
        'products',
        'stock_items',
        'stock_groups',
        'godowns',
        'units',
        'billing_customers',
        'customer_addresses',
        'customer_payments',
        'bills',
        'bill_items',
        'ledgers',
        'groups',
        'vouchers',
        'voucher_entries',
        'users',
        'user_groups',
        'permission_levels',
        'companies',
        'quotations',
        'quotation_items'
    ];
    v_non_make_notifs_before BIGINT := 0;
    v_non_make_notifs_after BIGINT := 0;
    v_non_make_audit_before BIGINT := 0;
    v_non_make_audit_after BIGINT := 0;
    v_non_make_shipping_before BIGINT := 0;
    v_non_make_shipping_after BIGINT := 0;
BEGIN
    -- 1. Snapshot preserved table row counts BEFORE cleanup
    FOREACH tbl IN ARRAY preserved_tables LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('SELECT count(*) FROM public.%I', tbl) INTO cnt;
            INSERT INTO _cleanup_preserved_counts (table_name, before_count) VALUES (tbl, cnt);
        END IF;
    END LOOP;

    IF to_regclass('public.notifications') IS NOT NULL THEN
        SELECT count(*) INTO v_non_make_notifs_before
        FROM public.notifications
        WHERE NOT (
            COALESCE(action_path, '') LIKE '/make/track%'
            OR COALESCE(metadata->>'type', '') IN (
                'make_order',
                'make_production_approval_requested',
                'make_production_approval_decision',
                'make_stage_update'
            )
            OR (metadata ? 'order_id' AND COALESCE(metadata->>'type', '') LIKE 'make%')
        );
    END IF;

    IF to_regclass('public.system_audit_log') IS NOT NULL THEN
        SELECT count(*) INTO v_non_make_audit_before
        FROM public.system_audit_log
        WHERE NOT (
            COALESCE(entity_type, '') IN (
                'make_order',
                'make_order_item',
                'make_order_payment',
                'make_order_update',
                'make_order_version',
                'make_order_approval',
                'make_order_alteration_log',
                'make_order_part'
            )
            OR (UPPER(COALESCE(module, '')) = 'MAKE' AND COALESCE(entity_type, '') LIKE 'make_order%')
        );
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'bill_shipping' AND column_name = 'make_order_id'
    ) THEN
        SELECT count(*) INTO v_non_make_shipping_before
        FROM public.bill_shipping
        WHERE make_order_id IS NULL;
    END IF;

    -- 2. Delete MAKE order child records in strict FK dependency order
    FOREACH tbl IN ARRAY ARRAY[
        'make_order_payments',
        'make_order_updates',
        'make_order_versions',
        'make_order_approvals',
        'make_order_alteration_log',
        'make_order_parts',
        'make_order_items'
    ] LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            EXECUTE format('DELETE FROM public.%I', tbl);
        END IF;
    END LOOP;

    -- 3. Delete strictly MAKE-order-linked records from shared shipping/chatter/audit/notification tables
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'shipping_status_log' AND column_name = 'make_order_id'
    ) THEN
        DELETE FROM public.shipping_status_log WHERE make_order_id IS NOT NULL;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'bill_shipping' AND column_name = 'make_order_id'
    ) THEN
        DELETE FROM public.bill_shipping WHERE make_order_id IS NOT NULL;
    END IF;

    IF to_regclass('public.document_chatter_logs') IS NOT NULL THEN
        DELETE FROM public.document_chatter_logs WHERE LOWER(document_type) IN ('make_order', 'make_orders');
    END IF;

    IF to_regclass('public.field_audit_logs') IS NOT NULL THEN
        DELETE FROM public.field_audit_logs WHERE LOWER(table_name) IN (
            'make_orders',
            'make_order_items',
            'make_order_payments',
            'make_order_updates',
            'make_order_versions',
            'make_order_approvals',
            'make_order_alteration_log',
            'make_order_parts'
        );
    END IF;

    IF to_regclass('public.notifications') IS NOT NULL THEN
        DELETE FROM public.notifications
        WHERE COALESCE(action_path, '') LIKE '/make/track%'
           OR COALESCE(metadata->>'type', '') IN (
                'make_order',
                'make_production_approval_requested',
                'make_production_approval_decision',
                'make_stage_update'
           )
           OR (metadata ? 'order_id' AND COALESCE(metadata->>'type', '') LIKE 'make%');
    END IF;

    IF to_regclass('public.system_audit_log') IS NOT NULL THEN
        DELETE FROM public.system_audit_log
        WHERE COALESCE(entity_type, '') IN (
                'make_order',
                'make_order_item',
                'make_order_payment',
                'make_order_update',
                'make_order_version',
                'make_order_approval',
                'make_order_alteration_log',
                'make_order_part'
           )
           OR (UPPER(COALESCE(module, '')) = 'MAKE' AND COALESCE(entity_type, '') LIKE 'make_order%');
    END IF;

    -- 4. Delete MAKE order headers after all children & shared references are cleared
    IF to_regclass('public.make_orders') IS NOT NULL THEN
        DELETE FROM public.make_orders;
    END IF;

    -- 5. Reset MAKE order sequences cleanly
    FOREACH tbl IN ARRAY ARRAY[
        'make_orders',
        'make_order_items',
        'make_order_payments',
        'make_order_updates',
        'make_order_versions',
        'make_order_approvals',
        'make_order_alteration_log',
        'make_order_parts'
    ] LOOP
        IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
            PERFORM setval(pg_get_serial_sequence(format('public.%I', tbl), 'id'), 1, FALSE);
        END IF;
    END LOOP;

    -- 6. Strict post-cleanup invariants: zero MAKE order rows/orphans and 100% preserved masters
    FOR tbl, cnt IN SELECT table_name, before_count FROM _cleanup_preserved_counts LOOP
        DECLARE
            after_cnt BIGINT;
        BEGIN
            EXECUTE format('SELECT count(*) FROM public.%I', tbl) INTO after_cnt;
            IF after_cnt <> cnt THEN
                RAISE EXCEPTION 'ABORT CLEANUP: Preserved table % row count changed (% -> %)', tbl, cnt, after_cnt;
            END IF;
        END;
    END LOOP;

    IF to_regclass('public.notifications') IS NOT NULL THEN
        SELECT count(*) INTO v_non_make_notifs_after FROM public.notifications;
        IF v_non_make_notifs_after <> v_non_make_notifs_before THEN
            RAISE EXCEPTION 'ABORT CLEANUP: Non-MAKE notifications altered (% -> %)', v_non_make_notifs_before, v_non_make_notifs_after;
        END IF;
    END IF;

    IF to_regclass('public.system_audit_log') IS NOT NULL THEN
        SELECT count(*) INTO v_non_make_audit_after FROM public.system_audit_log;
        IF v_non_make_audit_after <> v_non_make_audit_before THEN
            RAISE EXCEPTION 'ABORT CLEANUP: Non-MAKE audit log entries altered (% -> %)', v_non_make_audit_before, v_non_make_audit_after;
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'bill_shipping' AND column_name = 'make_order_id'
    ) THEN
        SELECT count(*) INTO v_non_make_shipping_after FROM public.bill_shipping WHERE make_order_id IS NULL;
        IF v_non_make_shipping_after <> v_non_make_shipping_before THEN
            RAISE EXCEPTION 'ABORT CLEANUP: Non-MAKE shipping entries altered (% -> %)', v_non_make_shipping_before, v_non_make_shipping_after;
        END IF;
    END IF;
END $$;

COMMIT;
