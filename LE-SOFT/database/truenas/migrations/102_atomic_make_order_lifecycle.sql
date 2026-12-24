-- Migration 102: shared atomic MAKE order lifecycle RPCs.
-- Consolidates item removal/quantity edits, version approval/rejection,
-- production stage advancement, production release approval request/decision,
-- designer pricing/spec revision, and post/pre-production order alteration
-- into single-transaction, session-authenticated PostgreSQL RPCs under row lock.
-- Additive compatibility migration: no legacy grants revoked and no triggers altered.
BEGIN;

DO $owner$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'le_make_payment_rpc_owner') THEN
        CREATE ROLE le_make_payment_rpc_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_roles
         WHERE rolname = 'le_make_payment_rpc_owner'
           AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolcanlogin OR rolinherit OR rolreplication)
    ) OR EXISTS (
        SELECT 1 FROM pg_auth_members m
         JOIN pg_roles r ON r.oid = m.roleid OR r.oid = m.member
         WHERE r.rolname = 'le_make_payment_rpc_owner'
    ) THEN
        RAISE EXCEPTION 'le_make_payment_rpc_owner must remain a constrained, isolated NOLOGIN role.';
    END IF;
END $owner$;

REVOKE CREATE ON SCHEMA public FROM le_make_payment_rpc_owner;
GRANT USAGE ON SCHEMA public TO le_make_payment_rpc_owner;
GRANT USAGE ON SCHEMA le_portal_private, extensions TO le_make_payment_rpc_owner;
GRANT SELECT, UPDATE, DELETE ON public.make_order_items TO le_make_payment_rpc_owner;
GRANT SELECT, INSERT ON public.make_order_versions TO le_make_payment_rpc_owner;
GRANT INSERT ON public.make_order_approvals TO le_make_payment_rpc_owner;
GRANT SELECT, INSERT ON public.make_order_updates TO le_make_payment_rpc_owner;
GRANT INSERT ON public.make_order_alteration_log TO le_make_payment_rpc_owner;
GRANT SELECT (id, product_code, product_name, is_active, sale_price, max_discount_type, max_discount_value)
    ON public.make_products TO le_make_payment_rpc_owner;

DO $lifecycle_sequences$
DECLARE
    v_seq regclass;
    v_tbl text;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY['public.make_order_versions', 'public.make_order_approvals', 'public.make_order_alteration_log', 'public.make_order_updates'] LOOP
        v_seq := pg_get_serial_sequence(v_tbl, 'id')::regclass;
        IF v_seq IS NOT NULL THEN
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO le_make_payment_rpc_owner', v_seq);
        END IF;
    END LOOP;
END $lifecycle_sequences$;

-- 1. Atomic item removal during initial designer review (before Sales approval).
CREATE OR REPLACE FUNCTION public.le_make_desktop_remove_order_item(
    p_session_token text,
    p_order_id bigint,
    p_item_id bigint,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    target_item public.make_order_items%ROWTYPE;
    actor_role text;
    actor_name text;
    remaining_count integer;
    total_qty integer;
    single_product_name text;
    remaining_json jsonb;
    updated_details jsonb;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role NOT IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer', 'admin', 'superadmin', 'manager') THEN
        RAISE EXCEPTION 'Only Furniture Designers or Administrators can remove an order item.' USING ERRCODE = '42501';
    END IF;
    IF p_order_id IS NULL OR p_order_id <= 0 OR p_item_id IS NULL OR p_item_id <= 0 THEN
        RAISE EXCEPTION 'Valid order and item identifiers are required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while item removal was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while item removal was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot remove an item from a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(o.approval_status, '') <> 'awaiting_designer' THEN
        RAISE EXCEPTION 'Items can only be removed during the initial designer review, before Sales approval.' USING ERRCODE = '22023';
    END IF;
    IF o.bill_id IS NOT NULL OR o.bill_item_id IS NOT NULL THEN
        RAISE EXCEPTION 'This order is linked to a bill and its items cannot be removed here.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(o.money_received, 0) > 0
       OR EXISTS (SELECT 1 FROM public.make_order_payments pay WHERE pay.order_id = p_order_id) THEN
        RAISE EXCEPTION 'This order has received payment. Reconcile the payment before removing an item.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO target_item
      FROM public.make_order_items
     WHERE id = p_item_id AND order_id = p_order_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The selected item is no longer part of this order.' USING ERRCODE = 'P0002';
    END IF;

    SELECT count(*)::integer INTO remaining_count
      FROM public.make_order_items
     WHERE order_id = p_order_id AND id <> p_item_id;
    IF remaining_count < 1 THEN
        RAISE EXCEPTION 'An order must keep at least one product. Cancel the entire order if it should not proceed.' USING ERRCODE = '22023';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'User');

    INSERT INTO public.make_order_alteration_log(
        order_id, order_number, altered_by, user_role, action_type,
        field_name, old_value, new_value, reason, altered_at
    ) VALUES (
        p_order_id, coalesce(o.order_number, ''), actor_name, actor_role,
        'product_removed_during_designer_review', 'make_order_items',
        format('%s (Qty: %s)', coalesce(target_item.product_name, 'Item'), coalesce(target_item.quantity, 1)),
        'Removed during designer review', 'Designer review before Sales approval', now_ts
    );

    DELETE FROM public.make_order_items WHERE id = p_item_id AND order_id = p_order_id;

    SELECT coalesce(sum(greatest(1, coalesce(quantity, 1))), 0)::integer,
           coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id ASC), '[]'::jsonb),
           (array_agg(i.product_name ORDER BY i.id ASC))[1]
      INTO total_qty, remaining_json, single_product_name
      FROM public.make_order_items i
     WHERE i.order_id = p_order_id;

    updated_details := CASE
        WHEN o.custom_details IS NOT NULL AND jsonb_typeof(o.custom_details) = 'object'
        THEN o.custom_details || jsonb_build_object('items', remaining_json)
        ELSE o.custom_details
    END;

    UPDATE public.make_orders
       SET quantity = greatest(1, total_qty),
           furniture_name = CASE WHEN remaining_count = 1 AND nullif(btrim(single_product_name), '') IS NOT NULL
                                 THEN single_product_name ELSE o.furniture_name END,
           custom_details = updated_details,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        coalesce(o.status, 'Awaiting Pricing'),
        format('Furniture Designer removed %s (Qty: %s) during initial review.', coalesce(target_item.product_name, 'Item'), coalesce(target_item.quantity, 1)),
        format('%s (%s)', actor_name, actor_role)
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'removed_item_id', p_item_id,
        'quantity', greatest(1, total_qty),
        'updated_at', now_ts
    );
END $fn$;

-- 2. Atomic item quantity update during initial designer review (before Sales approval).
CREATE OR REPLACE FUNCTION public.le_make_desktop_update_item_quantity(
    p_session_token text,
    p_order_id bigint,
    p_item_id bigint,
    p_quantity integer,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    target_item public.make_order_items%ROWTYPE;
    actor_role text;
    actor_name text;
    old_qty integer;
    total_qty integer;
    updated_items_json jsonb;
    updated_details jsonb;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role NOT IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer', 'admin', 'superadmin', 'manager') THEN
        RAISE EXCEPTION 'Only Furniture Designers or Administrators can change item quantities during initial review.' USING ERRCODE = '42501';
    END IF;
    IF p_order_id IS NULL OR p_order_id <= 0 OR p_item_id IS NULL OR p_item_id <= 0
       OR p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 100000 THEN
        RAISE EXCEPTION 'Quantity must be a positive whole number.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while item quantity was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while item quantity was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot change item quantities on a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(o.approval_status, '') <> 'awaiting_designer' THEN
        RAISE EXCEPTION 'Item quantities can only be changed during initial designer review, before Sales approval.' USING ERRCODE = '22023';
    END IF;
    IF o.bill_id IS NOT NULL OR o.bill_item_id IS NOT NULL THEN
        RAISE EXCEPTION 'This order is linked to a bill and its items cannot be changed here.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(o.money_received, 0) > 0
       OR EXISTS (SELECT 1 FROM public.make_order_payments pay WHERE pay.order_id = p_order_id) THEN
        RAISE EXCEPTION 'This order has received payment. Reconcile the payment before changing item quantities.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO target_item
      FROM public.make_order_items
     WHERE id = p_item_id AND order_id = p_order_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'The selected item is no longer part of this order.' USING ERRCODE = 'P0002';
    END IF;

    old_qty := greatest(1, coalesce(target_item.quantity, 1));
    IF old_qty = p_quantity THEN
        RETURN jsonb_build_object(
            'success', true,
            'unchanged', true,
            'order_id', p_order_id,
            'item_id', p_item_id,
            'quantity', p_quantity,
            'updated_at', o.updated_at
        );
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'User');

    INSERT INTO public.make_order_alteration_log(
        order_id, order_number, altered_by, user_role, action_type,
        field_name, old_value, new_value, reason, altered_at
    ) VALUES (
        p_order_id, coalesce(o.order_number, ''), actor_name, actor_role,
        'quantity_change_during_designer_review', format('quantity (item #%s)', p_item_id),
        old_qty::text, p_quantity::text, 'Designer review before Sales approval', now_ts
    );

    UPDATE public.make_order_items
       SET quantity = p_quantity
     WHERE id = p_item_id AND order_id = p_order_id;

    SELECT coalesce(sum(greatest(1, coalesce(quantity, 1))), 0)::integer,
           coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id ASC), '[]'::jsonb)
      INTO total_qty, updated_items_json
      FROM public.make_order_items i
     WHERE i.order_id = p_order_id;

    updated_details := CASE
        WHEN o.custom_details IS NOT NULL AND jsonb_typeof(o.custom_details) = 'object'
        THEN o.custom_details || jsonb_build_object('items', updated_items_json)
        ELSE o.custom_details
    END;

    UPDATE public.make_orders
       SET quantity = greatest(1, total_qty),
           custom_details = updated_details,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        coalesce(o.status, 'Awaiting Pricing'),
        format('%s quantity changed from %s to %s during designer review.', coalesce(target_item.product_name, 'Item'), old_qty, p_quantity),
        format('%s (%s)', actor_name, actor_role)
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'item_id', p_item_id,
        'old_quantity', old_qty,
        'quantity', p_quantity,
        'total_quantity', greatest(1, total_qty),
        'updated_at', now_ts
    );
END $fn$;

-- 3. Atomic MAKE order approval (shared between Electron and WordPress portal).
CREATE OR REPLACE FUNCTION public.le_make_desktop_approve_order(
    p_session_token text,
    p_order_id bigint,
    p_version_number integer DEFAULT NULL,
    p_comments text DEFAULT NULL,
    p_override jsonb DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_salesperson boolean;
    can_override boolean;
    has_2331 boolean := false;
    is_2331_resolved boolean := false;
    is_loss_making boolean := false;
    override_reason text := '';
    cost_snapshot numeric(14,2) := NULL;
    effective_cost numeric(14,2) := 0;
    due_amount numeric(14,2) := 0;
    has_hold boolean := false;
    approval_version integer;
    now_ts timestamptz := clock_timestamp();
    next_details jsonb;
    approval_notes text;
    items_json jsonb;
    item_count integer;
    target_2331_count integer;
    other_priced_total numeric(14,2) := 0;
    total_2331_qty integer := 0;
    single_item_id bigint;
    single_item_qty integer;
    remaining_cost numeric(14,2);
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role IN ('auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'make_factory_manager', 'factory') THEN
        RAISE EXCEPTION 'Forbidden: this user role cannot approve MAKE orders.' USING ERRCODE = '42501';
    END IF;

    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_salesperson := actor_role IN ('salesperson', 'salesman', 'sales');
    IF NOT is_admin AND NOT is_salesperson
       AND coalesce(
           (a.permissions->>'approve_make_orders')::boolean,
           (a.permissions->>'write_make')::boolean,
           (a.permissions->>'make')::boolean,
           false
       ) IS FALSE THEN
        RAISE EXCEPTION 'Forbidden: MAKE order approval permission required.' USING ERRCODE = '42501';
    END IF;

    IF p_order_id IS NULL OR p_order_id <= 0 THEN
        RAISE EXCEPTION 'A valid order ID is required.' USING ERRCODE = '22023';
    END IF;
    IF p_override IS NOT NULL AND jsonb_typeof(p_override) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Override payload must be a JSON object.' USING ERRCODE = '22023';
    END IF;
    IF length(coalesce(p_comments, '')) > 4000 THEN
        RAISE EXCEPTION 'Approval comments are too long.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.current_stage, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot approve a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF is_salesperson AND o.salesman_id IS NOT NULL AND o.salesman_id IS DISTINCT FROM a.id THEN
        RAISE EXCEPTION 'Forbidden: Salespersons can only approve their own orders.' USING ERRCODE = '42501';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order was modified by another user during approval.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while approval was being saved.' USING ERRCODE = 'PT409';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'Staff');
    can_override := is_admin
        OR coalesce((a.permissions->>'make_pricing_override')::boolean, false)
        OR coalesce((a.permissions->>'pricing_override')::boolean, false);
    override_reason := btrim(coalesce(p_override->>'overrideReason', p_override->>'override_reason', ''));

    IF o.sale_price IS NOT NULL AND coalesce(o.sale_price, 0) < coalesce(o.cost_price, 0) THEN
        is_loss_making := true;
    END IF;
    IF is_loss_making THEN
        IF override_reason = '' THEN
            RAISE EXCEPTION 'Sale price is below cost price. An authorized pricing override reason is required.' USING ERRCODE = '22023';
        END IF;
        IF NOT can_override THEN
            RAISE EXCEPTION 'Forbidden: Only Administrators or Managers can authorize a pricing override on a loss-making order.' USING ERRCODE = '42501';
        END IF;
    END IF;

    has_2331 := coalesce(o.furniture_name, '') LIKE '%2331%'
        OR coalesce(o.description, '') LIKE '%2331%'
        OR coalesce(o.approval_status, '') = 'pending_pricing_review'
        OR coalesce(o.hold_reason, '') LIKE '%2331%'
        OR coalesce(o.custom_details->>'pricing_review_product', '') = '2331'
        OR coalesce((o.custom_details->>'pricing_review_required')::boolean, false)
        OR EXISTS (
            SELECT 1
              FROM public.make_order_items i
              LEFT JOIN public.make_products p ON p.id = i.product_id
             WHERE i.order_id = p_order_id
               AND (coalesce(i.product_name, '') LIKE '%2331%' OR coalesce(p.product_code, '') = '2331')
        );

    effective_cost := round(coalesce(o.cost_price, 0), 2);
    IF has_2331 THEN
        is_2331_resolved := coalesce(o.admin_approval_status, '') = 'approved'
            AND NOT coalesce(o.production_hold, false)
            AND coalesce(o.approval_status, '') <> 'pending_pricing_review';
        IF NOT is_2331_resolved THEN
            IF NOT is_admin THEN
                RAISE EXCEPTION 'Cannot approve order containing Product 2331 while its pricing review remains unresolved. Administrative pricing approval is required.' USING ERRCODE = '42501';
            END IF;
            IF override_reason = '' THEN
                RAISE EXCEPTION 'Product 2331 requires an authorized administrative override with an explicit reason to resolve its pricing review before approval.' USING ERRCODE = '22023';
            END IF;
            cost_snapshot := nullif(coalesce(
                p_override->>'verifiedCost',
                p_override->>'authorizedCostSnapshot',
                p_override->>'costSnapshot',
                p_override->>'verified_cost'
            ), '')::numeric;
            IF cost_snapshot IS NOT NULL THEN
                cost_snapshot := round(cost_snapshot, 2);
            END IF;
            IF effective_cost <= 0 AND (cost_snapshot IS NULL OR cost_snapshot <= 0) THEN
                RAISE EXCEPTION 'A reason alone cannot authorize production for Product 2331 while manufacturing cost is unknown. A verified cost or authorized per-order cost snapshot (> 0) is required.' USING ERRCODE = '22023';
            END IF;
            IF cost_snapshot IS NOT NULL AND cost_snapshot > 0 THEN
                effective_cost := cost_snapshot;
            END IF;
        END IF;
    END IF;

    due_amount := round(coalesce(o.amount_due, 0), 2);
    has_hold := (due_amount > 0 OR coalesce(o.production_hold, false))
        AND coalesce(o.admin_approval_status, '') <> 'approved';
    IF has_hold AND NOT is_admin THEN
        RAISE EXCEPTION 'Order is on Production Hold with an outstanding balance (%). Administrator release approval is required.', due_amount
            USING ERRCODE = '42501';
    END IF;

    approval_version := greatest(1, coalesce(p_version_number, o.current_version, 1));
    next_details := coalesce(o.custom_details, '{}'::jsonb);

    IF is_loss_making AND override_reason <> '' THEN
        next_details := next_details || jsonb_build_object(
            'pricing_override', jsonb_build_object(
                'actor_id', a.id,
                'actor_name', actor_name,
                'actor_role', a.role,
                'timestamp', now_ts,
                'reason', override_reason,
                'cost_price', round(coalesce(o.cost_price, 0), 2),
                'sale_price', round(coalesce(o.sale_price, 0), 2),
                'margin_delta', round(coalesce(o.sale_price, 0) - coalesce(o.cost_price, 0), 2)
            )
        );
    END IF;

    IF has_2331 AND NOT is_2331_resolved THEN
        next_details := next_details || jsonb_build_object(
            'pricing_review_required', true,
            'pricing_review_status', 'RESOLVED_BY_OVERRIDE',
            'pricing_review_override', jsonb_build_object(
                'actor_id', a.id,
                'actor_name', actor_name,
                'actor_role', a.role,
                'timestamp', now_ts,
                'reason', override_reason,
                'decision', 'override_approved',
                'product_code', '2331',
                'verified_cost', effective_cost,
                'cost_snapshot', effective_cost
            )
        );
    END IF;

    -- Snapshot verified cost onto make_order_items for Product 2331 override inside the same transaction.
    IF has_2331 AND effective_cost > 0 THEN
        SELECT count(*)::integer INTO item_count
          FROM public.make_order_items WHERE order_id = p_order_id;
        IF item_count = 1 THEN
            SELECT id, greatest(1, coalesce(quantity, 1))
              INTO single_item_id, single_item_qty
              FROM public.make_order_items WHERE order_id = p_order_id LIMIT 1;
            UPDATE public.make_order_items
               SET item_cost_price = round(effective_cost / single_item_qty, 2)
             WHERE id = single_item_id AND order_id = p_order_id;
        ELSIF item_count > 1 THEN
            SELECT count(*)::integer,
                   coalesce(sum(greatest(1, coalesce(i.quantity, 1))), 0)::integer
              INTO target_2331_count, total_2331_qty
              FROM public.make_order_items i
              LEFT JOIN public.make_products p ON p.id = i.product_id
             WHERE i.order_id = p_order_id
               AND (coalesce(i.product_name, '') LIKE '%2331%' OR coalesce(p.product_code, '') = '2331');

            SELECT coalesce(sum(
                CASE WHEN coalesce(i.item_cost_price, 0) > 0
                     THEN i.item_cost_price * greatest(1, coalesce(i.quantity, 1))
                     ELSE 0 END
            ), 0)::numeric(14,2)
              INTO other_priced_total
              FROM public.make_order_items i
              LEFT JOIN public.make_products p ON p.id = i.product_id
             WHERE i.order_id = p_order_id
               AND NOT (coalesce(i.product_name, '') LIKE '%2331%' OR coalesce(p.product_code, '') = '2331');

            IF target_2331_count = 1 THEN
                SELECT i.id, greatest(1, coalesce(i.quantity, 1))
                  INTO single_item_id, single_item_qty
                  FROM public.make_order_items i
                  LEFT JOIN public.make_products p ON p.id = i.product_id
                 WHERE i.order_id = p_order_id
                   AND (coalesce(i.product_name, '') LIKE '%2331%' OR coalesce(p.product_code, '') = '2331')
                 LIMIT 1;
                remaining_cost := greatest(0, round(effective_cost - other_priced_total, 2));
                IF remaining_cost > 0 THEN
                    UPDATE public.make_order_items
                       SET item_cost_price = round(remaining_cost / single_item_qty, 2)
                     WHERE id = single_item_id AND order_id = p_order_id;
                END IF;
            ELSIF target_2331_count > 1 AND other_priced_total = 0 AND total_2331_qty > 0 THEN
                UPDATE public.make_order_items i
                   SET item_cost_price = round(effective_cost / total_2331_qty, 2)
                 WHERE i.order_id = p_order_id
                   AND (
                       coalesce(i.product_name, '') LIKE '%2331%'
                       OR EXISTS (
                           SELECT 1 FROM public.make_products p
                            WHERE p.id = i.product_id AND p.product_code = '2331'
                       )
                   );
            END IF;
        END IF;
    END IF;

    UPDATE public.make_orders
       SET status = 'Placed',
           approval_status = 'sales_approved',
           is_approved = true,
           approved_version = approval_version,
           approved_by = actor_name,
           approved_at = now_ts,
           cost_price = CASE WHEN has_2331 AND effective_cost > 0 THEN effective_cost ELSE o.cost_price END,
           admin_approval_status = CASE WHEN has_2331 AND NOT is_2331_resolved THEN 'approved' ELSE o.admin_approval_status END,
           production_hold = CASE WHEN has_2331 AND NOT is_2331_resolved THEN false ELSE o.production_hold END,
           admin_approval_decision_by = CASE WHEN has_2331 AND NOT is_2331_resolved THEN format('%s (%s)', actor_name, a.role) ELSE o.admin_approval_decision_by END,
           admin_approval_decision_at = CASE WHEN has_2331 AND NOT is_2331_resolved THEN now_ts ELSE o.admin_approval_decision_at END,
           admin_approval_notes = CASE WHEN has_2331 AND NOT is_2331_resolved THEN override_reason ELSE o.admin_approval_notes END,
           custom_details = next_details,
           updated_at = now_ts
     WHERE id = p_order_id;

    -- Ensure immutable version snapshot exists for this version
    IF NOT EXISTS (
        SELECT 1 FROM public.make_order_versions v
         WHERE v.order_id = p_order_id AND v.version_number = approval_version
    ) THEN
        SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id ASC), '[]'::jsonb)
          INTO items_json
          FROM public.make_order_items i
         WHERE i.order_id = p_order_id;

        INSERT INTO public.make_order_versions(
            order_id, version_number, snapshot, status, created_by, user_role,
            change_reason, cost_price, sale_price, changed_by, created_at
        )
        SELECT
            p_order_id,
            approval_version,
            jsonb_build_object('order', to_jsonb(ord), 'items', items_json, 'timestamp', now_ts),
            'approved',
            actor_name,
            a.role,
            CASE WHEN override_reason <> ''
                 THEN format('Order approval (Pricing override: %s)', override_reason)
                 ELSE 'Order approved' END,
            ord.cost_price,
            ord.sale_price,
            actor_name,
            now_ts
          FROM public.make_orders ord
         WHERE ord.id = p_order_id;
    END IF;

    approval_notes := CASE
        WHEN has_2331 AND override_reason <> ''
            THEN format('Product 2331 override approved with verified cost %s by %s (%s). Reason: %s', effective_cost, actor_name, a.role, override_reason)
        WHEN nullif(btrim(p_comments), '') IS NOT NULL
            THEN btrim(p_comments)
        WHEN override_reason <> ''
            THEN override_reason
        ELSE 'Order approved and placed into factory queue'
    END;

    INSERT INTO public.make_order_approvals(
        order_id, version_number, action, acted_by, user_role, notes_or_reason, created_at
    ) VALUES (
        p_order_id, approval_version, 'approved', actor_name, coalesce(a.role, 'staff'), approval_notes, now_ts
    );

    IF (is_loss_making OR has_2331) AND override_reason <> '' THEN
        INSERT INTO public.make_order_alteration_log(
            order_id, order_number, altered_by, user_role, action_type,
            field_name, old_value, new_value, reason, altered_at
        ) VALUES (
            p_order_id,
            coalesce(o.order_number, ''),
            actor_name,
            a.role,
            CASE WHEN has_2331 THEN 'pricing_review_override' ELSE 'pricing_override' END,
            CASE WHEN has_2331 THEN 'pricing_review_override' ELSE 'pricing_override' END,
            format('Cost %s, Sale %s', coalesce(o.cost_price, 0), coalesce(o.sale_price::text, 'NULL')),
            CASE WHEN has_2331
                 THEN format('Verified Cost %s (Approved by %s)', effective_cost, actor_name)
                 ELSE format('Loss override authorized by %s (%s)', actor_name, a.role) END,
            override_reason,
            now_ts
        );
    END IF;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        'Placed',
        left(format('Order v%s approved by %s.%s', approval_version, actor_name,
            CASE WHEN nullif(btrim(p_comments), '') IS NOT NULL THEN ' ' || btrim(p_comments) ELSE '' END), 4000),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'furniture_name', o.furniture_name,
        'designer_name', o.designer_name,
        'version', approval_version,
        'updated_at', now_ts
    );
END $fn$;

-- 4. Atomic MAKE order version rejection / revision request.
CREATE OR REPLACE FUNCTION public.le_make_desktop_reject_order_version(
    p_session_token text,
    p_order_id bigint,
    p_version_number integer DEFAULT NULL,
    p_reason text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_salesperson boolean;
    clean_reason text;
    reject_version integer;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role IN ('auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'make_factory_manager', 'factory') THEN
        RAISE EXCEPTION 'Forbidden: this user role cannot reject order versions.' USING ERRCODE = '42501';
    END IF;
    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_salesperson := actor_role IN ('salesperson', 'salesman', 'sales');
    IF NOT is_admin AND NOT is_salesperson
       AND coalesce(
           (a.permissions->>'approve_make_orders')::boolean,
           (a.permissions->>'write_make')::boolean,
           (a.permissions->>'make')::boolean,
           false
       ) IS FALSE THEN
        RAISE EXCEPTION 'Forbidden: permission required to request order revisions.' USING ERRCODE = '42501';
    END IF;

    clean_reason := btrim(coalesce(p_reason, ''));
    IF p_order_id IS NULL OR p_order_id <= 0 OR clean_reason = '' OR length(clean_reason) > 2000 THEN
        RAISE EXCEPTION 'A revision reason between 1 and 2000 characters is required.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF is_salesperson AND o.salesman_id IS NOT NULL AND o.salesman_id IS DISTINCT FROM a.id THEN
        RAISE EXCEPTION 'Forbidden: Salespersons can only reject their own orders.' USING ERRCODE = '42501';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled', 'delivered', 'completed')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot request revision on a cancelled or delivered order.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while revision request was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while revision request was being saved.' USING ERRCODE = 'PT409';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'Staff');
    reject_version := greatest(1, coalesce(p_version_number, o.current_version, 1));

    UPDATE public.make_orders
       SET approval_status = 'rejected',
           rejection_reason = clean_reason,
           status = 'Awaiting Pricing',
           is_approved = false,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_approvals(
        order_id, version_number, action, acted_by, user_role, notes_or_reason, created_at
    ) VALUES (
        p_order_id, reject_version, 'rejected', actor_name, coalesce(a.role, 'staff'), clean_reason, now_ts
    );

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        'Revision Requested',
        left(format('Version v%s rejected by %s. Reason: %s', reject_version, actor_name, clean_reason), 4000),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'version', reject_version,
        'updated_at', now_ts
    );
END $fn$;

-- 5. Atomic production stage advancement (shared between Electron and WordPress portal).
CREATE OR REPLACE FUNCTION public.le_make_desktop_advance_stage(
    p_session_token text,
    p_order_id bigint,
    p_target_stage text,
    p_note text DEFAULT NULL,
    p_photo_url text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_factory boolean;
    can_update_stage boolean;
    canonical_stage text;
    target_idx integer := -1;
    cur_stage_raw text;
    cur_idx integer := -1;
    clean_note text;
    final_photo_url text;
    now_ts timestamptz := clock_timestamp();
    stage_names text[] := ARRAY[
        'Work in process',
        'Production On Going',
        'Primary QC',
        'Color Ongoing (oven)',
        'QC Final',
        'Packaging',
        'Ready to Ship',
        'Delivered'
    ];
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role IN ('auditor', 'make_auditor', 'viewer') THEN
        RAISE EXCEPTION 'Forbidden: Read-only users cannot update production stages.' USING ERRCODE = '42501';
    END IF;

    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_factory := actor_role IN ('factory_manager', 'factory manager', 'make_factory_manager', 'factory');
    can_update_stage := is_admin OR is_factory
        OR coalesce((a.permissions->>'update_production_status')::boolean, false)
        OR (actor_role IN ('logistics', 'shipping', 'dispatch')
            AND lower(btrim(coalesce(p_target_stage, ''))) IN ('ready to ship', 'dispatch', 'delivered', 'completed'));
    IF NOT can_update_stage THEN
        RAISE EXCEPTION 'Forbidden: You do not have permission to update production stages.' USING ERRCODE = '42501';
    END IF;

    IF p_order_id IS NULL OR p_order_id <= 0 THEN
        RAISE EXCEPTION 'A valid order ID is required.' USING ERRCODE = '22023';
    END IF;
    clean_note := btrim(coalesce(p_note, ''));
    IF length(clean_note) > 4000 OR length(coalesce(p_photo_url, '')) > 2048 THEN
        RAISE EXCEPTION 'Stage update note or photo URL is too long.' USING ERRCODE = '22023';
    END IF;

    CASE lower(btrim(coalesce(p_target_stage, '')))
        WHEN 'work in process', 'work in progress', 'wip', 'cutting & woodworking' THEN target_idx := 0;
        WHEN 'production on going', 'in production', 'production ongoing', 'metalwork', 'upholstery' THEN target_idx := 1;
        WHEN 'primary qc' THEN target_idx := 2;
        WHEN 'color ongoing (oven)', 'color ongoing', 'polish & paint' THEN target_idx := 3;
        WHEN 'qc final', 'packaging & qc' THEN target_idx := 4;
        WHEN 'packaging' THEN target_idx := 5;
        WHEN 'ready to ship', 'dispatch' THEN target_idx := 6;
        WHEN 'delivered', 'completed' THEN target_idx := 7;
        ELSE
            RAISE EXCEPTION 'Invalid production stage: %', coalesce(p_target_stage, '') USING ERRCODE = '22023';
    END CASE;
    canonical_stage := stage_names[target_idx + 1];

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.current_stage, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot advance production stage: Order has been cancelled.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Conflict: Order was modified by another user. Refresh and retry.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Conflict: Order version changed. Refresh and retry.' USING ERRCODE = 'PT409';
    END IF;
    IF coalesce(o.production_hold, false) AND coalesce(o.admin_approval_status, '') <> 'approved' THEN
        RAISE EXCEPTION 'Cannot advance production stage: Order is on Production Hold. Administrator approval is required to proceed.' USING ERRCODE = '42501';
    END IF;

    cur_stage_raw := lower(btrim(coalesce(nullif(o.status, ''), o.current_stage, '')));
    CASE cur_stage_raw
        WHEN 'work in process', 'work in progress', 'wip', 'cutting & woodworking' THEN cur_idx := 0;
        WHEN 'production on going', 'in production', 'production ongoing', 'metalwork', 'upholstery' THEN cur_idx := 1;
        WHEN 'primary qc' THEN cur_idx := 2;
        WHEN 'color ongoing (oven)', 'color ongoing', 'polish & paint' THEN cur_idx := 3;
        WHEN 'qc final', 'packaging & qc' THEN cur_idx := 4;
        WHEN 'packaging' THEN cur_idx := 5;
        WHEN 'ready to ship', 'dispatch' THEN cur_idx := 6;
        WHEN 'delivered', 'completed' THEN cur_idx := 7;
        ELSE cur_idx := -1;
    END CASE;

    IF is_factory AND cur_idx < 0 AND target_idx = 0 THEN
        IF coalesce(o.approval_status, '') <> 'sales_approved' THEN
            RAISE EXCEPTION 'Salesperson approval is required before the factory can start production.' USING ERRCODE = '42501';
        END IF;
        IF coalesce(o.amount_due, 0) > 0 AND coalesce(o.admin_approval_status, '') <> 'approved' THEN
            RAISE EXCEPTION 'This order still has a due balance. Payment or admin release approval is required before production.' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF cur_idx < 0 THEN
        IF target_idx <> 0 THEN
            RAISE EXCEPTION 'Initial production stage must be "Work in process". Cannot start at "%".', canonical_stage USING ERRCODE = '22023';
        END IF;
    ELSE
        IF target_idx > cur_idx + 1 THEN
            RAISE EXCEPTION 'Stages must be updated sequentially. Next required stage is "%".', stage_names[cur_idx + 2] USING ERRCODE = '22023';
        END IF;
        IF target_idx < cur_idx THEN
            RAISE EXCEPTION 'Cannot regress production stage backwards without supervisor rework authorization.' USING ERRCODE = '22023';
        END IF;
    END IF;

    final_photo_url := coalesce(nullif(btrim(p_photo_url), ''), nullif(btrim(o.current_stage_photo), ''));
    IF final_photo_url IS NULL THEN
        SELECT nullif(btrim(u.photo_url), '')
          INTO final_photo_url
          FROM public.make_order_updates u
         WHERE u.order_id = p_order_id AND u.photo_url IS NOT NULL AND btrim(u.photo_url) <> ''
         ORDER BY u.created_at DESC
         LIMIT 1;
    END IF;

    IF target_idx >= 0 AND target_idx <= 4 AND final_photo_url IS NULL AND clean_note = '' THEN
        RAISE EXCEPTION 'Stage "%" requires either a completion photo or explanatory notes.', canonical_stage USING ERRCODE = '22023';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'Factory Manager');

    UPDATE public.make_orders
       SET status = canonical_stage,
           current_stage = canonical_stage,
           current_stage_photo = coalesce(final_photo_url, o.current_stage_photo),
           factory_manager_id = CASE WHEN is_factory OR o.factory_manager_id IS NULL THEN a.id ELSE o.factory_manager_id END,
           factory_manager_name = CASE WHEN is_factory OR nullif(btrim(o.factory_manager_name), '') IS NULL THEN actor_name ELSE o.factory_manager_name END,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_updates(
        order_id, status, stage, note, photo_url, photo_urls, actor_name, actor_role, updated_by
    ) VALUES (
        p_order_id,
        canonical_stage,
        canonical_stage,
        clean_note,
        final_photo_url,
        CASE WHEN final_photo_url IS NOT NULL THEN jsonb_build_array(final_photo_url) ELSE '[]'::jsonb END,
        actor_name,
        a.role,
        format('%s (%s)', actor_name, coalesce(a.role, 'Factory Manager'))
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'furniture_name', o.furniture_name,
        'salesman_id', o.salesman_id,
        'stage', canonical_stage,
        'photo_url', final_photo_url,
        'updated_at', now_ts
    );
END $fn$;

-- 6. Atomic request for administrator production release approval on a held/due order.
CREATE OR REPLACE FUNCTION public.le_make_desktop_request_production_approval(
    p_session_token text,
    p_order_id bigint,
    p_notes text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_salesperson boolean;
    req_perm jsonb;
    clean_notes text;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role IN ('auditor', 'make_auditor', 'viewer') THEN
        RAISE EXCEPTION 'Forbidden: Read-only users cannot request production release approval.' USING ERRCODE = '42501';
    END IF;

    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_salesperson := actor_role IN ('salesperson', 'salesman', 'sales');
    req_perm := a.permissions->'request_make_production_approval';
    IF NOT is_admin AND req_perm = 'false'::jsonb THEN
        RAISE EXCEPTION 'Forbidden: your user group cannot request production release approval.' USING ERRCODE = '42501';
    END IF;
    IF NOT is_admin AND NOT is_salesperson AND req_perm IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'Only Sales or Admin can request production release for an order with a due balance.' USING ERRCODE = '42501';
    END IF;

    clean_notes := nullif(btrim(coalesce(p_notes, '')), '');
    IF p_order_id IS NULL OR p_order_id <= 0 OR length(coalesce(clean_notes, '')) > 4000 THEN
        RAISE EXCEPTION 'Invalid production approval request payload.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF is_salesperson AND o.salesman_id IS NOT NULL AND o.salesman_id IS DISTINCT FROM a.id THEN
        RAISE EXCEPTION 'Forbidden: Salespersons can only request production approval for their own orders.' USING ERRCODE = '42501';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot request production approval for a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while production approval request was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while production approval request was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF coalesce(o.amount_due, 0) <= 0 THEN
        RAISE EXCEPTION 'This order has no outstanding payment due.' USING ERRCODE = '22023';
    END IF;
    IF coalesce(o.admin_approval_status, '') = 'approved' THEN
        RAISE EXCEPTION 'Admin has already approved this order for production.' USING ERRCODE = '22023';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'Staff');

    UPDATE public.make_orders
       SET admin_approval_status = 'pending',
           admin_approval_requested_by = actor_name,
           admin_approval_requested_at = now_ts,
           admin_approval_notes = clean_notes,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        'Pending Admin Approval',
        left('Production release approval requested from Admin' || CASE WHEN clean_notes IS NOT NULL THEN ': ' || clean_notes ELSE '' END, 4000),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'furniture_name', o.furniture_name,
        'amount_due', coalesce(o.amount_due, 0),
        'updated_at', now_ts,
        'message', 'Production approval request submitted to Administrators.'
    );
END $fn$;

-- 7. Atomic administrator decision (approve/reject) on a production release hold.
CREATE OR REPLACE FUNCTION public.le_make_desktop_decide_production_approval(
    p_session_token text,
    p_order_id bigint,
    p_decision text,
    p_notes text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    decide_perm jsonb;
    clean_decision text;
    clean_notes text;
    v_is_approved boolean;
    action_text text;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    is_admin := actor_role IN ('admin', 'superadmin');
    decide_perm := a.permissions->'decide_make_production_approval';
    IF actor_role IN ('auditor', 'make_auditor', 'viewer')
       OR (NOT is_admin AND decide_perm IS DISTINCT FROM 'true'::jsonb) THEN
        RAISE EXCEPTION 'Forbidden: Only Administrators can decide production approval.' USING ERRCODE = '42501';
    END IF;

    clean_decision := lower(btrim(coalesce(p_decision, '')));
    clean_notes := nullif(btrim(coalesce(p_notes, '')), '');
    IF p_order_id IS NULL OR p_order_id <= 0
       OR clean_decision NOT IN ('approved', 'rejected')
       OR length(coalesce(clean_notes, '')) > 4000 THEN
        RAISE EXCEPTION 'Decision must be approved or rejected.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot decide production approval for a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while production approval decision was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while production approval decision was being saved.' USING ERRCODE = 'PT409';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'Admin');
    v_is_approved := (clean_decision = 'approved');
    action_text := CASE WHEN v_is_approved THEN 'APPROVED' ELSE 'REJECTED' END;

    UPDATE public.make_orders
       SET admin_approval_status = clean_decision,
           admin_approval_decision_by = actor_name,
           admin_approval_decision_at = now_ts,
           admin_approval_notes = clean_notes,
           production_hold = NOT v_is_approved,
           updated_at = now_ts
     WHERE id = p_order_id;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        CASE WHEN v_is_approved THEN 'Approved for Production' ELSE 'Hold Confirmed' END,
        left(
            format('Production release %s by %s%s%s',
                action_text,
                actor_name,
                CASE WHEN clean_notes IS NOT NULL THEN ': ' || clean_notes ELSE '' END,
                CASE WHEN v_is_approved THEN ' (Production hold override active)' ELSE '' END
            ),
            4000
        ),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'furniture_name', o.furniture_name,
        'created_by', o.created_by,
        'decision', clean_decision,
        'production_hold', NOT v_is_approved,
        'updated_at', now_ts,
        'message', format('Production approval successfully %s.', clean_decision)
    );
END $fn$;

-- 8. Atomic designer pricing, item specifications, version snapshot, and financial summary update.
CREATE OR REPLACE FUNCTION public.le_make_desktop_save_pricing_and_specs(
    p_session_token text,
    p_order_id bigint,
    p_cost_price numeric DEFAULT NULL,
    p_sale_price numeric DEFAULT NULL,
    p_items jsonb DEFAULT NULL,
    p_modification_reason text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_protected_price_role boolean;
    can_edit_cost boolean;
    can_edit_sale boolean;
    item jsonb;
    existing_item public.make_order_items%ROWTYPE;
    seen_ids bigint[] := ARRAY[]::bigint[];
    item_id_val bigint;
    item_qty integer;
    item_cost numeric(14,2);
    item_sale numeric(14,2);
    has_item_cost boolean := false;
    has_item_sale boolean := false;
    calc_cost numeric(14,2) := 0;
    calc_sale numeric(14,2) := 0;
    final_cost numeric(14,2);
    final_sale numeric(14,2);
    ledger_total numeric(14,2);
    discount_val numeric(14,2);
    final_total numeric(14,2);
    due_val numeric(14,2);
    payment_status_val text;
    hold_val boolean;
    is_re_mod boolean;
    next_version integer;
    clean_reason text;
    latest_items_json jsonb;
    now_ts timestamptz := clock_timestamp();
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    IF actor_role IN ('auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'make_factory_manager', 'factory') THEN
        RAISE EXCEPTION 'Forbidden: this role cannot update MAKE pricing or specifications.' USING ERRCODE = '42501';
    END IF;

    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_protected_price_role := actor_role IN ('salesperson', 'salesman', 'sales', 'factory_manager', 'factory manager', 'factory');
    can_edit_cost := is_admin OR (
        NOT is_protected_price_role AND (
            CASE WHEN a.permissions ? 'set_make_cost_price'
                 THEN coalesce((a.permissions->>'set_make_cost_price')::boolean, false)
                 ELSE actor_role IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer')
            END
        )
    );
    can_edit_sale := is_admin OR (
        NOT is_protected_price_role AND (
            CASE WHEN a.permissions ? 'set_make_sale_price'
                 THEN coalesce((a.permissions->>'set_make_sale_price')::boolean, false)
                 ELSE actor_role IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer')
            END
        )
    );
    IF NOT is_admin AND actor_role NOT IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer')
       AND NOT can_edit_cost AND NOT can_edit_sale THEN
        RAISE EXCEPTION 'Forbidden: MAKE pricing permission required.' USING ERRCODE = '42501';
    END IF;

    IF p_order_id IS NULL OR p_order_id <= 0
       OR (p_items IS NOT NULL AND jsonb_typeof(p_items) IS DISTINCT FROM 'array')
       OR length(coalesce(p_modification_reason, '')) > 2000 THEN
        RAISE EXCEPTION 'Invalid pricing and specification payload.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot update pricing or specifications on a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('delivered', 'completed') THEN
        RAISE EXCEPTION 'Cannot update pricing or specifications on a delivered order.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while pricing was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while pricing was being saved.' USING ERRCODE = 'PT409';
    END IF;

    IF NOT can_edit_cost AND p_cost_price IS NOT NULL
       AND round(p_cost_price, 2) IS DISTINCT FROM round(coalesce(o.cost_price, 0), 2) THEN
        RAISE EXCEPTION 'Your user group cannot edit order cost prices.' USING ERRCODE = '42501';
    END IF;
    IF NOT can_edit_sale AND p_sale_price IS NOT NULL
       AND round(p_sale_price, 2) IS DISTINCT FROM round(o.sale_price, 2) THEN
        RAISE EXCEPTION 'Your user group cannot edit order sale prices.' USING ERRCODE = '42501';
    END IF;

    IF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN
        FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
            IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR nullif(item->>'id', '') IS NULL THEN
                RAISE EXCEPTION 'Every edited order item must include its current item ID.' USING ERRCODE = '22023';
            END IF;
            item_id_val := (item->>'id')::bigint;
            IF item_id_val = ANY(seen_ids) THEN
                RAISE EXCEPTION 'Duplicate order items were submitted.' USING ERRCODE = '22023';
            END IF;
            seen_ids := array_append(seen_ids, item_id_val);

            SELECT * INTO existing_item
              FROM public.make_order_items
             WHERE id = item_id_val AND order_id = p_order_id
             FOR UPDATE;
            IF NOT FOUND THEN
                RAISE EXCEPTION 'Order item % is no longer part of this order.', item_id_val USING ERRCODE = 'P0002';
            END IF;

            item_qty := greatest(1, coalesce(nullif(item->>'quantity', '')::integer, existing_item.quantity, 1));
            IF item_qty > 100000 THEN
                RAISE EXCEPTION 'Order item quantity is invalid.' USING ERRCODE = '22023';
            END IF;
            item_cost := round(greatest(0, coalesce(nullif(item->>'item_cost_price', '')::numeric, 0)), 2);
            item_sale := CASE WHEN nullif(item->>'item_sale_price', '') IS NOT NULL
                              THEN round(greatest(0, (item->>'item_sale_price')::numeric), 2)
                              ELSE NULL END;

            IF NOT can_edit_cost AND item_cost IS DISTINCT FROM round(coalesce(existing_item.item_cost_price, 0), 2) THEN
                RAISE EXCEPTION 'Your user group cannot edit order item cost prices.' USING ERRCODE = '42501';
            END IF;
            IF NOT can_edit_sale AND item_sale IS DISTINCT FROM (CASE WHEN existing_item.item_sale_price IS NOT NULL THEN round(existing_item.item_sale_price, 2) ELSE NULL END) THEN
                RAISE EXCEPTION 'Your user group cannot edit order item sale prices.' USING ERRCODE = '42501';
            END IF;
            IF NOT can_edit_cost AND item_qty IS DISTINCT FROM coalesce(existing_item.quantity, 1) THEN
                RAISE EXCEPTION 'Your user group cannot change item quantities through designer pricing.' USING ERRCODE = '42501';
            END IF;

            calc_cost := round(calc_cost + (item_cost * item_qty), 2);
            IF item_cost > 0 THEN
                has_item_cost := true;
            END IF;
            IF item_sale IS NOT NULL THEN
                calc_sale := round(calc_sale + (item_sale * item_qty), 2);
                has_item_sale := true;
            END IF;
        END LOOP;
    END IF;

    final_cost := CASE WHEN has_item_cost THEN calc_cost ELSE round(coalesce(p_cost_price, 0), 2) END;
    final_sale := CASE WHEN has_item_sale THEN calc_sale
                       WHEN p_sale_price IS NOT NULL THEN round(p_sale_price, 2)
                       ELSE NULL END;

    IF final_cost <= 0 THEN
        RAISE EXCEPTION 'Cost price must be greater than 0.' USING ERRCODE = '22023';
    END IF;
    IF final_sale IS NOT NULL AND final_sale < 0 THEN
        RAISE EXCEPTION 'Sale price cannot be negative.' USING ERRCODE = '22023';
    END IF;
    IF NOT can_edit_cost AND final_cost IS DISTINCT FROM round(coalesce(o.cost_price, 0), 2) THEN
        RAISE EXCEPTION 'Your user group cannot change the order cost total.' USING ERRCODE = '42501';
    END IF;
    IF NOT can_edit_sale AND final_sale IS DISTINCT FROM (CASE WHEN o.sale_price IS NOT NULL THEN round(o.sale_price, 2) ELSE NULL END) THEN
        RAISE EXCEPTION 'Your user group cannot change the order sale total.' USING ERRCODE = '42501';
    END IF;

    SELECT round(coalesce(sum(amount), 0), 2) INTO ledger_total
      FROM public.make_order_payments WHERE order_id = p_order_id;
    IF round(coalesce(o.money_received, 0), 2) IS DISTINCT FROM ledger_total THEN
        RAISE EXCEPTION 'Order payment summary does not reconcile with its ledger.' USING ERRCODE = '23514';
    END IF;

    IF final_sale IS NULL THEN
        discount_val := round(coalesce(o.discount_amount, 0), 2);
        final_total := NULL;
        due_val := 0;
        payment_status_val := coalesce(o.payment_status, 'unpaid');
        hold_val := coalesce(o.production_hold, false) AND coalesce(o.admin_approval_status, '') <> 'approved';
    ELSE
        IF lower(coalesce(o.discount_type, '')) = 'percent' AND coalesce(o.discount_value, 0) > 0 THEN
            IF o.discount_value > 100 THEN
                RAISE EXCEPTION 'Order discount is invalid.' USING ERRCODE = '22023';
            END IF;
            discount_val := round(final_sale * o.discount_value / 100, 2);
        ELSE
            discount_val := least(final_sale, round(coalesce(o.discount_amount, 0), 2));
        END IF;
        final_total := round(final_sale - discount_val, 2);
        due_val := round(final_total - ledger_total, 2);
        IF due_val < 0 THEN
            RAISE EXCEPTION 'Revised price cannot be lower than recorded payments.' USING ERRCODE = '22023';
        END IF;
        payment_status_val := CASE WHEN due_val = 0 THEN 'paid' WHEN ledger_total > 0 THEN 'partial' ELSE 'unpaid' END;
        hold_val := due_val > 0 AND coalesce(o.admin_approval_status, '') <> 'approved';
    END IF;

    -- Apply item updates atomically inside this transaction
    IF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN
        FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
            UPDATE public.make_order_items
               SET quantity = greatest(1, coalesce(nullif(item->>'quantity', '')::integer, quantity, 1)),
                   item_cost_price = round(greatest(0, coalesce(nullif(item->>'item_cost_price', '')::numeric, 0)), 2),
                   item_sale_price = CASE WHEN nullif(item->>'item_sale_price', '') IS NOT NULL
                                          THEN round(greatest(0, (item->>'item_sale_price')::numeric), 2)
                                          ELSE NULL END,
                   spec_name = CASE WHEN item ? 'spec_name' THEN coalesce(item->>'spec_name', '') ELSE spec_name END,
                   size_label = CASE WHEN item ? 'size_label' THEN coalesce(item->>'size_label', '') ELSE size_label END,
                   color_name = CASE WHEN item ? 'color_name' THEN coalesce(item->>'color_name', '') ELSE color_name END,
                   salesperson_note = CASE WHEN item ? 'salesperson_note' THEN nullif(item->>'salesperson_note', '') ELSE salesperson_note END,
                   designer_notes = CASE WHEN item ? 'designer_notes' THEN nullif(item->>'designer_notes', '') ELSE designer_notes END,
                   technical_drawing_url = CASE WHEN item ? 'technical_drawing_url' THEN nullif(item->>'technical_drawing_url', '') ELSE technical_drawing_url END
             WHERE id = (item->>'id')::bigint AND order_id = p_order_id;
        END LOOP;
    END IF;

    is_re_mod := coalesce(o.approved_version, 0) > 0
        OR coalesce(o.approval_status, '') = 'sales_approved'
        OR lower(btrim(coalesce(o.status, ''))) = 'placed';
    next_version := CASE WHEN is_re_mod THEN greatest(1, coalesce(o.current_version, 1)) + 1
                         ELSE greatest(1, coalesce(o.current_version, 1)) END;
    actor_name := coalesce(nullif(btrim(a.username), ''), 'Designer');
    clean_reason := nullif(btrim(coalesce(p_modification_reason, '')), '');

    UPDATE public.make_orders
       SET cost_price = final_cost,
           sale_price = final_sale,
           discount_amount = discount_val,
           final_price = final_total,
           money_received = ledger_total,
           amount_due = due_val,
           payment_status = payment_status_val,
           production_hold = hold_val,
           hold_reason = CASE WHEN hold_val THEN format('Outstanding balance of %s due', due_val) ELSE NULL END,
           current_version = next_version,
           approved_version = CASE WHEN is_re_mod THEN NULL ELSE o.approved_version END,
           approval_status = CASE WHEN is_re_mod THEN 'modification_pending_approval' ELSE 'awaiting_sales_approval' END,
           status = CASE WHEN is_re_mod THEN 'Modification Pending Approval' ELSE 'Awaiting Salesperson Approval' END,
           is_approved = CASE WHEN is_re_mod THEN false ELSE o.is_approved END,
           rejection_reason = NULL,
           updated_at = now_ts
     WHERE id = p_order_id;

    IF is_re_mod THEN
        INSERT INTO public.make_order_alteration_log(
            order_id, order_number, altered_by, user_role, action_type,
            field_name, old_value, new_value, reason, altered_at
        ) VALUES (
            p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'pricing_and_specs',
            'pricing_and_specs',
            format('v%s: Cost %s, Sale %s', coalesce(o.current_version, 1), coalesce(o.cost_price, 0), coalesce(o.sale_price, 0)),
            format('v%s: Cost %s, Sale %s', next_version, final_cost, coalesce(final_sale, 0)),
            coalesce(clean_reason, 'Designer adjusted individual product specifications/pricing'),
            now_ts
        );

        SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id ASC), '[]'::jsonb)
          INTO latest_items_json
          FROM public.make_order_items i
         WHERE i.order_id = p_order_id;

        INSERT INTO public.make_order_versions(
            order_id, version_number, snapshot, status, created_by, user_role,
            change_reason, cost_price, sale_price, changed_by, created_at
        )
        SELECT
            p_order_id,
            next_version,
            jsonb_build_object('order', to_jsonb(ord), 'items', latest_items_json, 'timestamp', now_ts),
            'pending',
            actor_name,
            a.role,
            coalesce(clean_reason, format('Designer submitted revised order v%s; salesperson re-approval required', next_version)),
            final_cost,
            final_sale,
            actor_name,
            now_ts
          FROM public.make_orders ord
         WHERE ord.id = p_order_id;
    END IF;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        'Pricing Updated',
        left(
            'Pricing updated'
            || CASE WHEN is_re_mod THEN format(' for revision v%s', next_version) ELSE '' END
            || CASE WHEN clean_reason IS NOT NULL THEN ': ' || clean_reason ELSE '' END,
            1000
        ),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'furniture_name', o.furniture_name,
        'salesman_id', o.salesman_id,
        'is_re_modification', is_re_mod,
        'version', next_version,
        'total_cost_price', final_cost,
        'total_sale_price', final_sale,
        'money_received', ledger_total,
        'amount_due', due_val,
        'payment_status', payment_status_val,
        'production_hold', hold_val,
        'updated_at', now_ts
    );
END $fn$;

-- 9. Atomic MAKE order alteration (pre-production designer/admin, post-production admin-only).
CREATE OR REPLACE FUNCTION public.le_make_desktop_alter_order(
    p_session_token text,
    p_order_id bigint,
    p_header_changes jsonb DEFAULT '{}'::jsonb,
    p_item_changes jsonb DEFAULT '[]'::jsonb,
    p_reason text DEFAULT NULL,
    p_expected_updated_at timestamptz DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
    a record;
    o public.make_orders%ROWTYPE;
    actor_role text;
    actor_name text;
    is_admin boolean;
    is_designer boolean;
    is_salesperson boolean;
    status_norm text;
    has_production_started boolean;
    action_ctx text;
    clean_reason text;
    item_upd jsonb;
    target_item_id bigint;
    cur_item public.make_order_items%ROWTYPE;
    first_item public.make_order_items%ROWTYPE;
    prod_row record;
    new_prod_id bigint;
    new_qty integer;
    new_cost numeric(14,2);
    new_sale numeric(14,2);
    items_modified boolean := false;
    changed_fields text[] := ARRAY[]::text[];
    audit_count integer := 0;
    item_count integer := 0;
    total_qty integer;
    total_cost numeric(14,2);
    any_priced_sale boolean;
    total_sale numeric(14,2);
    single_product_name text;
    ledger_total numeric(14,2);
    discount_val numeric(14,2);
    final_total numeric(14,2);
    due_val numeric(14,2);
    payment_status_val text;
    hold_val boolean;
    hold_reason_val text;
    designer_revising boolean;
    next_version integer;
    latest_items_json jsonb;
    now_ts timestamptz := clock_timestamp();
    v_field text;
    v_old text;
    v_new text;
    v_furniture_name text;
    v_description text;
    v_quantity integer;
    v_priority text;
    v_delivery_date text;
    v_target_delivery_date text;
    v_requested_delivery_date text;
    v_shipping_address text;
    v_delivery_address text;
    v_location_landmark text;
    v_receiver_name text;
    v_receiver_phone text;
    v_special_instructions text;
    v_customer_name text;
    v_customer_phone text;
    v_customer_email text;
    v_cost_price numeric(14,2);
    v_sale_price numeric(14,2);
BEGIN
    SELECT * INTO a FROM le_portal_private.erp_require_session_actor(p_session_token);
    IF a.id IS NULL THEN
        RAISE EXCEPTION 'Invalid operator session.' USING ERRCODE = '42501';
    END IF;
    actor_role := lower(btrim(coalesce(a.role, '')));
    is_admin := actor_role IN ('admin', 'superadmin', 'manager');
    is_designer := actor_role IN ('furniture_designer', 'furniture designer', 'designer', 'make_designer');
    is_salesperson := actor_role IN ('salesperson', 'salesman', 'sales');
    IF is_salesperson THEN
        RAISE EXCEPTION 'Forbidden: Salespersons cannot modify production orders.' USING ERRCODE = '42501';
    END IF;
    IF NOT is_admin AND NOT is_designer THEN
        RAISE EXCEPTION 'Forbidden: You do not have permission to modify this order.' USING ERRCODE = '42501';
    END IF;

    IF p_order_id IS NULL OR p_order_id <= 0
       OR jsonb_typeof(coalesce(p_header_changes, '{}'::jsonb)) IS DISTINCT FROM 'object'
       OR jsonb_typeof(coalesce(p_item_changes, '[]'::jsonb)) IS DISTINCT FROM 'array'
       OR length(coalesce(p_reason, '')) > 2000 THEN
        RAISE EXCEPTION 'Invalid order alteration payload.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO o FROM public.make_orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.' USING ERRCODE = 'P0002';
    END IF;
    IF lower(btrim(coalesce(o.status, ''))) IN ('cancelled', 'canceled')
       OR lower(btrim(coalesce(o.approval_status, ''))) IN ('cancelled', 'canceled') THEN
        RAISE EXCEPTION 'Cannot modify a cancelled order.' USING ERRCODE = '22023';
    END IF;
    IF p_expected_updated_at IS NOT NULL AND o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RAISE EXCEPTION 'Order changed while alteration was being saved.' USING ERRCODE = 'PT409';
    END IF;
    IF p_expected_version IS NOT NULL AND coalesce(o.current_version, 1) <> p_expected_version THEN
        RAISE EXCEPTION 'Order version changed while alteration was being saved.' USING ERRCODE = 'PT409';
    END IF;

    status_norm := lower(btrim(coalesce(o.status, '')));
    has_production_started := status_norm IN (
        'production on going', 'in production', 'primary qc', 'color ongoing',
        'color ongoing (oven)', 'qc final', 'packaging', 'ready to ship',
        'delivered', 'welding', 'painting', 'ready for dispatch'
    );
    IF has_production_started AND NOT is_admin THEN
        RAISE EXCEPTION 'Order has entered "%". At or after "Production On Going", only Administrators can modify orders.', o.status
            USING ERRCODE = '42501';
    END IF;

    actor_name := coalesce(nullif(btrim(a.username), ''), 'System');
    action_ctx := CASE WHEN has_production_started THEN 'admin_post_production_override' ELSE 'order_modification' END;
    clean_reason := btrim(coalesce(p_reason, ''));

    SELECT count(*)::integer INTO item_count FROM public.make_order_items WHERE order_id = p_order_id;

    -- Process item_changes
    IF jsonb_array_length(coalesce(p_item_changes, '[]'::jsonb)) > 0 THEN
        FOR item_upd IN SELECT value FROM jsonb_array_elements(p_item_changes) LOOP
            IF jsonb_typeof(item_upd) IS DISTINCT FROM 'object' THEN
                CONTINUE;
            END IF;
            target_item_id := coalesce(nullif(item_upd->>'id', '')::bigint, nullif(item_upd->>'itemId', '')::bigint);
            IF target_item_id IS NOT NULL THEN
                SELECT * INTO cur_item FROM public.make_order_items WHERE id = target_item_id AND order_id = p_order_id FOR UPDATE;
            ELSIF item_count = 1 THEN
                SELECT * INTO cur_item FROM public.make_order_items WHERE order_id = p_order_id ORDER BY id ASC LIMIT 1 FOR UPDATE;
            ELSE
                CONTINUE;
            END IF;
            IF NOT FOUND THEN
                CONTINUE;
            END IF;

            new_prod_id := coalesce(nullif(item_upd->>'productId', '')::bigint, nullif(item_upd->>'product_id', '')::bigint);
            IF new_prod_id IS NOT NULL AND new_prod_id IS DISTINCT FROM cur_item.product_id THEN
                SELECT id, product_name, product_code INTO prod_row
                  FROM public.make_products WHERE id = new_prod_id;
                IF FOUND THEN
                    UPDATE public.make_order_items
                       SET product_id = prod_row.id,
                           product_name = prod_row.product_name,
                           is_customized = false
                     WHERE id = cur_item.id AND order_id = p_order_id;
                    INSERT INTO public.make_order_alteration_log(
                        order_id, order_number, altered_by, user_role, action_type,
                        field_name, old_value, new_value, reason, altered_at
                    ) VALUES (
                        p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'product_replacement',
                        'product_id',
                        format('%s (ID: %s)', coalesce(cur_item.product_name, ''), coalesce(cur_item.product_id::text, '')),
                        format('%s (ID: %s)', coalesce(prod_row.product_name, ''), prod_row.id),
                        clean_reason, now_ts
                    );
                    audit_count := audit_count + 1;
                    changed_fields := array_append(changed_fields, 'product');
                    items_modified := true;
                END IF;
            END IF;

            IF item_upd ? 'quantity' AND nullif(item_upd->>'quantity', '') IS NOT NULL THEN
                new_qty := greatest(1, (item_upd->>'quantity')::integer);
                IF new_qty > 100000 THEN
                    RAISE EXCEPTION 'Order item quantity is invalid.' USING ERRCODE = '22023';
                END IF;
                IF new_qty IS DISTINCT FROM coalesce(cur_item.quantity, 1) THEN
                    UPDATE public.make_order_items SET quantity = new_qty WHERE id = cur_item.id AND order_id = p_order_id;
                    INSERT INTO public.make_order_alteration_log(
                        order_id, order_number, altered_by, user_role, action_type,
                        field_name, old_value, new_value, reason, altered_at
                    ) VALUES (
                        p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'quantity_change',
                        format('quantity (item #%s)', cur_item.id),
                        coalesce(cur_item.quantity, 1)::text, new_qty::text, clean_reason, now_ts
                    );
                    audit_count := audit_count + 1;
                    changed_fields := array_append(changed_fields, 'quantity');
                    items_modified := true;
                END IF;
            END IF;

            IF item_upd ? 'spec_name' AND (item_upd->>'spec_name') IS DISTINCT FROM cur_item.spec_name THEN
                UPDATE public.make_order_items
                   SET spec_name = item_upd->>'spec_name',
                       spec_id = coalesce(nullif(item_upd->>'spec_id', '')::bigint, nullif(item_upd->>'specId', '')::bigint)
                 WHERE id = cur_item.id AND order_id = p_order_id;
                changed_fields := array_append(changed_fields, 'specification');
                items_modified := true;
            END IF;
            IF item_upd ? 'size_label' AND (item_upd->>'size_label') IS DISTINCT FROM cur_item.size_label THEN
                UPDATE public.make_order_items
                   SET size_label = item_upd->>'size_label',
                       size_id = coalesce(nullif(item_upd->>'size_id', '')::bigint, nullif(item_upd->>'sizeId', '')::bigint)
                 WHERE id = cur_item.id AND order_id = p_order_id;
                changed_fields := array_append(changed_fields, 'size');
                items_modified := true;
            END IF;
            IF item_upd ? 'color_name' AND (item_upd->>'color_name') IS DISTINCT FROM cur_item.color_name THEN
                UPDATE public.make_order_items
                   SET color_name = item_upd->>'color_name',
                       color_id = coalesce(nullif(item_upd->>'color_id', '')::bigint, nullif(item_upd->>'colorId', '')::bigint)
                 WHERE id = cur_item.id AND order_id = p_order_id;
                changed_fields := array_append(changed_fields, 'color');
                items_modified := true;
            END IF;
            IF item_upd ? 'item_cost_price' THEN
                IF nullif(item_upd->>'item_cost_price', '') IS NULL THEN
                    IF cur_item.item_cost_price IS NOT NULL THEN
                        UPDATE public.make_order_items SET item_cost_price = NULL WHERE id = cur_item.id AND order_id = p_order_id;
                        items_modified := true;
                    END IF;
                ELSE
                    new_cost := round((item_upd->>'item_cost_price')::numeric, 2);
                    IF new_cost < 0 THEN
                        RAISE EXCEPTION 'Item cost price must be a non-negative number.' USING ERRCODE = '22023';
                    END IF;
                    IF new_cost IS DISTINCT FROM cur_item.item_cost_price THEN
                        UPDATE public.make_order_items SET item_cost_price = new_cost WHERE id = cur_item.id AND order_id = p_order_id;
                        items_modified := true;
                    END IF;
                END IF;
            END IF;
            IF item_upd ? 'item_sale_price' THEN
                IF nullif(item_upd->>'item_sale_price', '') IS NULL THEN
                    IF cur_item.item_sale_price IS NOT NULL THEN
                        UPDATE public.make_order_items SET item_sale_price = NULL WHERE id = cur_item.id AND order_id = p_order_id;
                        items_modified := true;
                    END IF;
                ELSE
                    new_sale := round((item_upd->>'item_sale_price')::numeric, 2);
                    IF new_sale < 0 THEN
                        RAISE EXCEPTION 'Item sale price must be a non-negative number.' USING ERRCODE = '22023';
                    END IF;
                    IF new_sale IS DISTINCT FROM cur_item.item_sale_price THEN
                        UPDATE public.make_order_items SET item_sale_price = new_sale WHERE id = cur_item.id AND order_id = p_order_id;
                        items_modified := true;
                    END IF;
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- Flat single-item shortcuts on header_changes (product_id, quantity)
    IF item_count > 0 THEN
        SELECT * INTO first_item FROM public.make_order_items WHERE order_id = p_order_id ORDER BY id ASC LIMIT 1 FOR UPDATE;
        IF coalesce(p_header_changes, '{}'::jsonb) ? 'product_id' AND nullif(p_header_changes->>'product_id', '') IS NOT NULL THEN
            new_prod_id := (p_header_changes->>'product_id')::bigint;
            IF new_prod_id IS DISTINCT FROM first_item.product_id THEN
                SELECT id, product_name, product_code INTO prod_row FROM public.make_products WHERE id = new_prod_id;
                IF FOUND THEN
                    UPDATE public.make_order_items
                       SET product_id = prod_row.id, product_name = prod_row.product_name, is_customized = false
                     WHERE id = first_item.id AND order_id = p_order_id;
                    INSERT INTO public.make_order_alteration_log(
                        order_id, order_number, altered_by, user_role, action_type,
                        field_name, old_value, new_value, reason, altered_at
                    ) VALUES (
                        p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'product_replacement',
                        'product_id',
                        format('%s (ID: %s)', coalesce(first_item.product_name, ''), coalesce(first_item.product_id::text, '')),
                        format('%s (ID: %s)', coalesce(prod_row.product_name, ''), prod_row.id),
                        clean_reason, now_ts
                    );
                    audit_count := audit_count + 1;
                    changed_fields := array_append(changed_fields, 'product');
                    items_modified := true;
                END IF;
            END IF;
        END IF;
        IF coalesce(p_header_changes, '{}'::jsonb) ? 'quantity'
           AND nullif(p_header_changes->>'quantity', '') IS NOT NULL
           AND NOT ('quantity' = ANY(changed_fields)) THEN
            new_qty := greatest(1, (p_header_changes->>'quantity')::integer);
            IF new_qty > 100000 THEN
                RAISE EXCEPTION 'Order quantity is invalid.' USING ERRCODE = '22023';
            END IF;
            IF new_qty IS DISTINCT FROM coalesce(first_item.quantity, 1) THEN
                UPDATE public.make_order_items SET quantity = new_qty WHERE id = first_item.id AND order_id = p_order_id;
                INSERT INTO public.make_order_alteration_log(
                    order_id, order_number, altered_by, user_role, action_type,
                    field_name, old_value, new_value, reason, altered_at
                ) VALUES (
                    p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'quantity_change',
                    'quantity', coalesce(first_item.quantity, 1)::text, new_qty::text, clean_reason, now_ts
                );
                audit_count := audit_count + 1;
                changed_fields := array_append(changed_fields, 'quantity');
                items_modified := true;
            END IF;
        END IF;
    END IF;

    -- Initialize header values from current order
    v_furniture_name := o.furniture_name;
    v_description := o.description;
    v_quantity := coalesce(o.quantity, 1);
    v_priority := o.priority;
    v_delivery_date := o.delivery_date;
    v_target_delivery_date := o.target_delivery_date;
    v_requested_delivery_date := o.requested_delivery_date;
    v_shipping_address := o.shipping_address;
    v_delivery_address := o.delivery_address;
    v_location_landmark := o.location_landmark;
    v_receiver_name := o.receiver_name;
    v_receiver_phone := o.receiver_phone;
    v_special_instructions := o.special_instructions;
    v_customer_name := o.customer_name;
    v_customer_phone := o.customer_phone;
    v_customer_email := o.customer_email;
    v_cost_price := o.cost_price;
    v_sale_price := o.sale_price;
    discount_val := o.discount_amount;
    final_total := o.final_price;
    ledger_total := round(coalesce(o.money_received, 0), 2);
    due_val := o.amount_due;
    payment_status_val := o.payment_status;
    hold_val := o.production_hold;
    hold_reason_val := o.hold_reason;

    IF items_modified THEN
        SELECT coalesce(sum(greatest(1, coalesce(quantity, 1))), 1)::integer,
               round(coalesce(sum(greatest(1, coalesce(quantity, 1)) * coalesce(item_cost_price, 0)), 0), 2),
               bool_or(item_sale_price IS NOT NULL),
               round(coalesce(sum(greatest(1, coalesce(quantity, 1)) * coalesce(item_sale_price, 0)), 0), 2),
               (array_agg(product_name ORDER BY id ASC))[1]
          INTO total_qty, total_cost, any_priced_sale, total_sale, single_product_name
          FROM public.make_order_items
         WHERE order_id = p_order_id;

        v_quantity := total_qty;
        v_cost_price := total_cost;
        v_sale_price := CASE WHEN any_priced_sale THEN total_sale ELSE o.sale_price END;
        IF item_count = 1 AND nullif(btrim(single_product_name), '') IS NOT NULL THEN
            v_furniture_name := single_product_name;
        END IF;

        SELECT round(coalesce(sum(amount), 0), 2) INTO ledger_total
          FROM public.make_order_payments WHERE order_id = p_order_id;
        IF round(coalesce(o.money_received, 0), 2) IS DISTINCT FROM ledger_total THEN
            RAISE EXCEPTION 'Order payment summary does not reconcile with its ledger.' USING ERRCODE = '23514';
        END IF;

        IF v_sale_price IS NULL THEN
            discount_val := round(coalesce(o.discount_amount, 0), 2);
            final_total := NULL;
            due_val := 0;
            payment_status_val := coalesce(o.payment_status, 'unpaid');
            hold_val := coalesce(o.production_hold, false) AND coalesce(o.admin_approval_status, '') <> 'approved';
            hold_reason_val := o.hold_reason;
        ELSE
            IF lower(coalesce(o.discount_type, '')) = 'percent' AND coalesce(o.discount_value, 0) > 0 THEN
                discount_val := round(v_sale_price * o.discount_value / 100, 2);
            ELSE
                discount_val := least(v_sale_price, round(coalesce(o.discount_amount, 0), 2));
            END IF;
            final_total := round(v_sale_price - discount_val, 2);
            due_val := round(final_total - ledger_total, 2);
            IF due_val < 0 THEN
                RAISE EXCEPTION 'Altered order total cannot be lower than recorded payments.' USING ERRCODE = '22023';
            END IF;
            payment_status_val := CASE WHEN due_val = 0 THEN 'paid' WHEN ledger_total > 0 THEN 'partial' ELSE 'unpaid' END;
            hold_val := due_val > 0 AND coalesce(o.admin_approval_status, '') <> 'approved';
            hold_reason_val := CASE WHEN hold_val THEN format('Outstanding balance of %s due', due_val) ELSE NULL END;
        END IF;
    END IF;

    -- Allowlisted header changes
    FOREACH v_field IN ARRAY ARRAY[
        'furniture_name', 'description', 'quantity', 'priority',
        'delivery_date', 'target_delivery_date', 'requested_delivery_date',
        'shipping_address', 'delivery_address', 'location_landmark',
        'receiver_name', 'receiver_phone', 'special_instructions',
        'customer_name', 'customer_phone', 'customer_email'
    ] LOOP
        IF NOT (coalesce(p_header_changes, '{}'::jsonb) ? v_field) THEN
            CONTINUE;
        END IF;
        IF v_field = 'quantity' AND ('quantity' = ANY(changed_fields)) THEN
            CONTINUE;
        END IF;
        v_new := coalesce(p_header_changes->>v_field, '');
        CASE v_field
            WHEN 'furniture_name' THEN v_old := coalesce(o.furniture_name, '');
            WHEN 'description' THEN v_old := coalesce(o.description, '');
            WHEN 'quantity' THEN v_old := coalesce(o.quantity::text, '');
            WHEN 'priority' THEN v_old := coalesce(o.priority, '');
            WHEN 'delivery_date' THEN v_old := coalesce(o.delivery_date, '');
            WHEN 'target_delivery_date' THEN v_old := coalesce(o.target_delivery_date, '');
            WHEN 'requested_delivery_date' THEN v_old := coalesce(o.requested_delivery_date, '');
            WHEN 'shipping_address' THEN v_old := coalesce(o.shipping_address, '');
            WHEN 'delivery_address' THEN v_old := coalesce(o.delivery_address, '');
            WHEN 'location_landmark' THEN v_old := coalesce(o.location_landmark, '');
            WHEN 'receiver_name' THEN v_old := coalesce(o.receiver_name, '');
            WHEN 'receiver_phone' THEN v_old := coalesce(o.receiver_phone, '');
            WHEN 'special_instructions' THEN v_old := coalesce(o.special_instructions, '');
            WHEN 'customer_name' THEN v_old := coalesce(o.customer_name, '');
            WHEN 'customer_phone' THEN v_old := coalesce(o.customer_phone, '');
            WHEN 'customer_email' THEN v_old := coalesce(o.customer_email, '');
        END CASE;

        IF v_old IS DISTINCT FROM v_new THEN
            CASE v_field
                WHEN 'furniture_name' THEN v_furniture_name := coalesce(nullif(p_header_changes->>v_field, ''), o.furniture_name);
                WHEN 'description' THEN v_description := p_header_changes->>v_field;
                WHEN 'quantity' THEN
                    v_quantity := greatest(1, (p_header_changes->>v_field)::integer);
                    IF v_quantity > 100000 THEN RAISE EXCEPTION 'Order quantity is invalid.' USING ERRCODE = '22023'; END IF;
                WHEN 'priority' THEN v_priority := p_header_changes->>v_field;
                WHEN 'delivery_date' THEN v_delivery_date := p_header_changes->>v_field;
                WHEN 'target_delivery_date' THEN v_target_delivery_date := p_header_changes->>v_field;
                WHEN 'requested_delivery_date' THEN v_requested_delivery_date := p_header_changes->>v_field;
                WHEN 'shipping_address' THEN v_shipping_address := p_header_changes->>v_field;
                WHEN 'delivery_address' THEN v_delivery_address := p_header_changes->>v_field;
                WHEN 'location_landmark' THEN v_location_landmark := p_header_changes->>v_field;
                WHEN 'receiver_name' THEN v_receiver_name := p_header_changes->>v_field;
                WHEN 'receiver_phone' THEN v_receiver_phone := p_header_changes->>v_field;
                WHEN 'special_instructions' THEN v_special_instructions := p_header_changes->>v_field;
                WHEN 'customer_name' THEN v_customer_name := p_header_changes->>v_field;
                WHEN 'customer_phone' THEN v_customer_phone := p_header_changes->>v_field;
                WHEN 'customer_email' THEN v_customer_email := p_header_changes->>v_field;
            END CASE;

            INSERT INTO public.make_order_alteration_log(
                order_id, order_number, altered_by, user_role, action_type,
                field_name, old_value, new_value, reason, altered_at
            ) VALUES (
                p_order_id, coalesce(o.order_number, ''), actor_name, a.role,
                CASE WHEN v_field = 'quantity' THEN 'quantity_change' ELSE action_ctx END,
                v_field, v_old, v_new, clean_reason, now_ts
            );
            audit_count := audit_count + 1;
            changed_fields := array_append(changed_fields, v_field);
        END IF;
    END LOOP;

    IF NOT items_modified AND audit_count = 0 THEN
        RETURN jsonb_build_object(
            'success', true,
            'changed', '[]'::jsonb,
            'message', 'No changes detected',
            'order_number', o.order_number,
            'updated_at', o.updated_at
        );
    END IF;

    designer_revising := is_designer AND (
        coalesce(o.approved_version, 0) > 0
        OR coalesce(o.approval_status, '') = 'sales_approved'
        OR status_norm = 'placed'
    );
    next_version := CASE WHEN designer_revising THEN greatest(1, coalesce(o.current_version, 1)) + 1
                         ELSE greatest(1, coalesce(o.current_version, 1)) END;

    UPDATE public.make_orders
       SET furniture_name = v_furniture_name,
           description = v_description,
           quantity = v_quantity,
           priority = v_priority,
           delivery_date = v_delivery_date,
           target_delivery_date = v_target_delivery_date,
           requested_delivery_date = v_requested_delivery_date,
           shipping_address = v_shipping_address,
           delivery_address = v_delivery_address,
           location_landmark = v_location_landmark,
           receiver_name = v_receiver_name,
           receiver_phone = v_receiver_phone,
           special_instructions = v_special_instructions,
           customer_name = v_customer_name,
           customer_phone = v_customer_phone,
           customer_email = v_customer_email,
           cost_price = v_cost_price,
           sale_price = v_sale_price,
           discount_amount = discount_val,
           final_price = final_total,
           money_received = ledger_total,
           amount_due = due_val,
           payment_status = payment_status_val,
           production_hold = hold_val,
           hold_reason = hold_reason_val,
           current_version = next_version,
           approved_version = CASE WHEN designer_revising THEN NULL ELSE o.approved_version END,
           approval_status = CASE WHEN designer_revising THEN 'modification_pending_approval' ELSE o.approval_status END,
           status = CASE WHEN designer_revising THEN 'Modification Pending Approval' ELSE o.status END,
           is_approved = CASE WHEN designer_revising THEN false ELSE o.is_approved END,
           rejection_reason = CASE WHEN designer_revising THEN NULL ELSE o.rejection_reason END,
           updated_at = now_ts
     WHERE id = p_order_id;

    IF designer_revising THEN
        SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id ASC), '[]'::jsonb)
          INTO latest_items_json
          FROM public.make_order_items i
         WHERE i.order_id = p_order_id;

        INSERT INTO public.make_order_versions(
            order_id, version_number, snapshot, status, created_by, user_role,
            change_reason, cost_price, sale_price, changed_by, created_at
        )
        SELECT
            p_order_id,
            next_version,
            jsonb_build_object('order', to_jsonb(ord), 'items', latest_items_json, 'timestamp', now_ts),
            'pending',
            actor_name,
            a.role,
            coalesce(nullif(clean_reason, ''), format('Designer submitted revised order v%s; salesperson re-approval is required.', next_version)),
            ord.cost_price,
            ord.sale_price,
            actor_name,
            now_ts
          FROM public.make_orders ord
         WHERE ord.id = p_order_id;

        INSERT INTO public.make_order_alteration_log(
            order_id, order_number, altered_by, user_role, action_type,
            field_name, old_value, new_value, reason, altered_at
        ) VALUES (
            p_order_id, coalesce(o.order_number, ''), actor_name, a.role, 'order_version',
            'order_version',
            format('v%s', greatest(1, coalesce(o.current_version, 1))),
            format('v%s', next_version),
            coalesce(nullif(clean_reason, ''), 'Designer modification requires salesperson re-approval'),
            now_ts
        );
    END IF;

    INSERT INTO public.make_order_updates(order_id, status, note, updated_by)
    VALUES (
        p_order_id,
        CASE WHEN designer_revising THEN 'Modification Pending Approval' ELSE coalesce(o.status, 'Placed') END,
        left(
            format('Order modified by %s (%s): %s%s',
                actor_name,
                a.role,
                array_to_string(ARRAY(SELECT DISTINCT x FROM unnest(changed_fields) AS x), ', '),
                CASE WHEN clean_reason <> '' THEN '. Reason: ' || clean_reason ELSE '' END
            ),
            4000
        ),
        actor_name
    );

    RETURN jsonb_build_object(
        'success', true,
        'order_id', p_order_id,
        'order_number', o.order_number,
        'changed', (SELECT coalesce(jsonb_agg(DISTINCT x), '[]'::jsonb) FROM unnest(changed_fields) AS x),
        'version', next_version,
        'updated_at', now_ts
    );
END $fn$;

REVOKE ALL ON FUNCTION public.le_make_desktop_remove_order_item(text,bigint,bigint,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_update_item_quantity(text,bigint,bigint,integer,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_approve_order(text,bigint,integer,text,jsonb,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_reject_order_version(text,bigint,integer,text,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_advance_stage(text,bigint,text,text,text,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_request_production_approval(text,bigint,text,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_decide_production_approval(text,bigint,text,text,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_save_pricing_and_specs(text,bigint,numeric,numeric,jsonb,text,timestamptz,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.le_make_desktop_alter_order(text,bigint,jsonb,jsonb,text,timestamptz,integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.le_make_desktop_remove_order_item(text,bigint,bigint,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_update_item_quantity(text,bigint,bigint,integer,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_approve_order(text,bigint,integer,text,jsonb,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_reject_order_version(text,bigint,integer,text,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_advance_stage(text,bigint,text,text,text,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_request_production_approval(text,bigint,text,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_decide_production_approval(text,bigint,text,text,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_save_pricing_and_specs(text,bigint,numeric,numeric,jsonb,text,timestamptz,integer) TO nas_authenticated;
GRANT EXECUTE ON FUNCTION public.le_make_desktop_alter_order(text,bigint,jsonb,jsonb,text,timestamptz,integer) TO nas_authenticated;

ALTER FUNCTION public.le_make_desktop_remove_order_item(text,bigint,bigint,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_update_item_quantity(text,bigint,bigint,integer,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_approve_order(text,bigint,integer,text,jsonb,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_reject_order_version(text,bigint,integer,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_advance_stage(text,bigint,text,text,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_request_production_approval(text,bigint,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_decide_production_approval(text,bigint,text,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_save_pricing_and_specs(text,bigint,numeric,numeric,jsonb,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;
ALTER FUNCTION public.le_make_desktop_alter_order(text,bigint,jsonb,jsonb,text,timestamptz,integer) OWNER TO le_make_payment_rpc_owner;

REVOKE CREATE ON SCHEMA public FROM le_make_payment_rpc_owner;
NOTIFY pgrst, 'reload schema';
COMMIT;
