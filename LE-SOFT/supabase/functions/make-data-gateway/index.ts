import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  actorHas,
  actorIsActive,
  actorIsAdmin,
  actorIsDesigner,
  actorIsFactory,
  actorIsSalesman,
  authorizeGatewayTimelineWrite,
  authorizeGatewayOperation,
  GATEWAY_MAX_QUERY_CALLS,
  GATEWAY_MAX_MUTATION_ROWS,
  GATEWAY_MAX_RESULT_ROWS,
  GATEWAY_TABLES,
  safeProfileFieldsForGateway,
  sanitizeGatewayRow,
  validateGatewayQuery,
  validateGatewayMutationPayload,
  evaluateFailoverLease,
  type MakeGatewayActor,
} from '../_shared/make-authorization.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Vary': 'Authorization',
};
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const ALLOWED_CALLS = new Set([
  'select', 'insert', 'update', 'upsert', 'delete', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte',
  'in', 'is', 'contains', 'containedBy', 'overlaps', 'match', 'filter', 'or', 'not',
  'order', 'limit', 'range', 'single', 'maybeSingle',
]);
const MUTATIONS = new Set(['insert', 'update', 'upsert', 'delete']);
const ORDER_CHILDREN = new Set([
  'make_order_items', 'make_order_parts', 'make_order_payments', 'make_order_updates',
  'make_order_versions', 'make_order_approvals', 'make_order_alteration_log',
]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

async function readLimitedBody(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let reading = true;
  while (reading) {
    const { done, value } = await reader.read();
    if (done) {
      reading = false;
      continue;
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function keyFromEnvironment(legacyNames: string[], mapName: string): string | null {
  for (const name of legacyNames) {
    const value = Deno.env.get(name)?.trim();
    if (value) return value;
  }
  const raw = Deno.env.get(mapName);
  if (!raw) return null;
  try {
    const map = JSON.parse(raw);
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const preferred = typeof map.default === 'string' ? map.default : null;
    if (preferred) return preferred;
    const first = Object.values(map).find(value => typeof value === 'string' && value.trim());
    return typeof first === 'string' ? first : null;
  } catch {
    return null;
  }
}

function reject(message: string, status = 403, code = 'GATEWAY_FORBIDDEN'): Response {
  return json({ error: { message, code } }, status);
}

function fieldsOf(payload: unknown): string[] {
  return [...new Set(payloadRows(payload).flatMap(row => Object.keys(row)))];
}

function payloadRows(payload: unknown): Record<string, any>[] {
  if (Array.isArray(payload)) return payload.filter(row => row && typeof row === 'object');
  return payload && typeof payload === 'object' ? [payload as Record<string, any>] : [];
}

function stripCredentialFields(payload: unknown): unknown {
  const clean = (value: any): any => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== 'object') return value;
    const out = { ...value };
    delete out.password_hash;
    return out;
  };
  return clean(payload);
}

function deniedWriteFields(table: string, operation: string, fields: string[], payload: unknown, actor: MakeGatewayActor): string | null {
  if (table === 'users' && fields.some(field => ['password_hash', 'force_logout'].includes(field))) {
    return 'Credential hashes and force-logout controls are not writable through the cloud gateway.';
  }
  if (table === 'users' && !actorIsAdmin(actor) && fields.some(field => ['auth_id', 'group_id', 'role', 'is_active'].includes(field))) {
    return 'Only an administrator can change staff identity or access fields.';
  }
  if (table === 'user_groups' && fields.includes('is_active') && !actorIsAdmin(actor)) {
    return 'Only an administrator can activate or deactivate access groups.';
  }

  const contains = (...names: string[]) => fields.some(field => names.includes(field));
  if (table === 'make_products') {
    if (contains('cost_price') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_cost_price'))) return 'Cost price changes require designer pricing permission.';
    if (contains('sale_price', 'max_discount_type', 'max_discount_value') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_sale_price'))) return 'Sale price and discount changes require designer pricing permission.';
    if (contains('blueprint_url', 'product_drawing_url') && !(actorIsAdmin(actor) || actorIsDesigner(actor))) return 'Only a furniture designer or administrator can attach product drawings.';
  }
  if (table === 'make_orders') {
    const safeInitialSalesOrder = operation === 'insert' && actorIsSalesman(actor) && actorHas(actor, 'write_make');
    if (contains('cost_price') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_cost_price') || safeInitialSalesOrder)) return 'Cost price changes require designer pricing permission.';
    if (contains('sale_price', 'custom_price', 'discount_type', 'discount_value', 'discount_amount', 'final_price', 'total_price') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_sale_price') || safeInitialSalesOrder)) return 'Sale price changes require designer pricing permission.';
    if (contains('current_stage', 'current_stage_photo', 'factory_manager_id', 'factory_manager_name') && !(actorIsAdmin(actor) || actorHas(actor, 'update_make_production_stage'))) return 'Production updates require production-stage permission.';
    const rows = payloadRows(payload);
    const asksApproval = rows.some(row => row.is_approved === true || row.approval_status === 'sales_approved' ||
      row.approved_version !== undefined && row.approved_version !== null ||
      row.approved_by !== undefined && row.approved_by !== null || row.approved_at !== undefined && row.approved_at !== null);
    const asksDesignerReview = rows.some(row => ['awaiting_designer', 'awaiting_sales_approval', 'priced', 'modification_pending_approval'].includes(String(row.approval_status || '').toLowerCase()) ||
      row.is_approved === false || Object.prototype.hasOwnProperty.call(row, 'approved_version') && row.approved_version === null);
    const cancelsOrder = rows.some(row => String(row.approval_status || '').toLowerCase() === 'cancelled');
    if (asksApproval && !(actorIsAdmin(actor) || actorHas(actor, 'approve_make_order'))) return 'Order approval permission is required.';
    if (asksDesignerReview && !(actorIsAdmin(actor) || actorIsDesigner(actor) && (actorHas(actor, 'set_make_cost_price') || actorHas(actor, 'set_make_sale_price') || actorHas(actor, 'alter_make')) || safeInitialSalesOrder)) return 'Designer review and pricing permission is required.';
    if (cancelsOrder && !(actorIsAdmin(actor) || actorHas(actor, 'delete_make_order') || actorHas(actor, 'make_delete'))) return 'Cancelling an order requires order deletion permission.';
    if (contains('admin_approval_decision_by', 'admin_approval_decision_at') && !actorIsAdmin(actor)) return 'Only an administrator can decide a production release request.';
    const requestFields = ['admin_approval_requested_by', 'admin_approval_requested_at', 'admin_approval_notes'];
    const requestsProductionRelease = fields.some(field => requestFields.includes(field)) || payloadRows(payload).some(row => row.admin_approval_status === 'pending');
    if (requestsProductionRelease && !(actorIsAdmin(actor) || actorHas(actor, 'request_make_production_approval'))) return 'Requesting production release with an outstanding balance requires permission.';
    const productionStateRows = payloadRows(payload).filter(row => Object.prototype.hasOwnProperty.call(row, 'admin_approval_status'));
    if (operation !== 'insert' && productionStateRows.some(row => row.admin_approval_status !== 'pending' && row.admin_approval_status !== 'approved' && row.admin_approval_status !== 'rejected') && !actorIsAdmin(actor)) return 'Only an administrator can reset the production release decision state.';
    if (productionStateRows.some(row => ['approved', 'rejected'].includes(String(row.admin_approval_status))) && !actorIsAdmin(actor)) return 'Only an administrator can decide a production release request.';
    if (contains('money_received', 'amount_due', 'payment_status', 'production_hold', 'hold_reason') && !(actorIsAdmin(actor) || actorHas(actor, 'make_record_payment') || safeInitialSalesOrder)) return 'Payment updates require payment-recording permission.';
    if (contains('salesman_id') && !actorIsAdmin(actor) && !safeInitialSalesOrder) return 'Sales staff cannot reassign an order to another salesperson.';
  }
  if (table === 'make_order_items') {
    const catalogOrderInsert = operation === 'insert' && actorIsSalesman(actor) && actorHas(actor, 'write_make');
    if (contains('item_cost_price') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_cost_price') || catalogOrderInsert)) return 'Only a designer or administrator can change item cost.';
    if (contains('item_sale_price', 'discount_type', 'discount_value', 'discount_amount', 'final_item_price', 'max_discount_type', 'max_discount_value') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_sale_price') || catalogOrderInsert)) return 'Only a designer or administrator can change item sale pricing.';
    if (actorIsFactory(actor) && operation !== 'read') return 'Factory managers update the production stage, not order items.';
  }
  if (table === 'make_costing_request_items') {
    if (contains('cost_price') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_cost_price'))) return 'Only a designer or administrator can set costing-request cost.';
    if (contains('sale_price', 'max_discount_type', 'max_discount_value') && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_sale_price'))) return 'Only a designer or administrator can set costing-request sale pricing.';
  }
  if (table === 'make_order_updates' && fields.some(field => !['order_id', 'status', 'note', 'updated_by', 'stage', 'photo_url', 'photo_urls', 'actor_name', 'actor_role', 'created_at'].includes(field))) {
    return 'Order progress updates contain unsupported fields.';
  }
  if (table === 'make_order_updates') {
    const timelineAuthorization = authorizeGatewayTimelineWrite(actor, payload);
    if (!timelineAuthorization.allowed) return timelineAuthorization.reason || 'Order timeline update is not permitted.';
  }
  if (table === 'make_order_versions' && fields.some(field => ['cost_price'].includes(field)) && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_cost_price'))) return 'Cost price changes require designer pricing permission.';
  if (table === 'make_order_versions' && fields.some(field => ['sale_price'].includes(field)) && !(actorIsAdmin(actor) || actorIsDesigner(actor) && actorHas(actor, 'set_make_sale_price'))) return 'Sale price changes require designer pricing permission.';
  return null;
}

function stampActorFields(table: string, operation: string, payload: any, actor: MakeGatewayActor): any {
  const rows = payloadRows(payload);
  if (!rows.length) return payload;
  const stamp = (row: Record<string, any>) => {
    const next = { ...row };
    const name = actor.full_name || actor.username || `staff-${actor.id}`;
    const role = actor.role || actor.group?.name || 'staff';
    const now = new Date().toISOString();
    if (operation === 'insert' && 'created_at' in next) next.created_at = now;
    if ('updated_at' in next) next.updated_at = now;
    if (operation !== 'insert') return next;
    if (table === 'make_products' && 'created_by' in next) next.created_by = actor.username || `staff-${actor.id}`;
    if (table === 'make_orders') {
      if ('created_by' in next) next.created_by = actor.username || `staff-${actor.id}`;
      if (!actorIsAdmin(actor)) {
        if ('salesman_id' in next) next.salesman_id = actor.id;
        if ('salesperson_name' in next) next.salesperson_name = name;
      }
    }
    if (table === 'make_costing_requests' && 'requester_name' in next) next.requester_name = name;
    if (table === 'make_costing_requests' && !actorIsAdmin(actor)) next.requested_by = actor.id;
    if (table === 'make_order_payments') next.received_by = name;
    if (table === 'make_order_updates') {
      next.updated_by = name;
      if ('actor_name' in next) next.actor_name = name;
      if ('actor_role' in next) next.actor_role = role;
    }
    if (table === 'make_order_approvals') {
      next.acted_by = name;
      next.user_role = role;
    }
    if (table === 'make_order_versions') {
      next.created_by = name;
      next.changed_by = name;
      next.user_role = role;
    }
    if (table === 'make_order_alteration_log') {
      next.altered_by = name;
      next.user_role = role;
    }
    return next;
  };
  return Array.isArray(payload) ? rows.map(stamp) : stamp(rows[0]);
}

function applyCalls(client: any, table: string, calls: Array<{ method: string; args: any[] }>): any {
  let query = client.from(table);
  for (const call of calls) query = query[call.method](...(call.args || []));
  return query;
}

async function resolveActor(db: any, authUserId: string): Promise<MakeGatewayActor | null> {
  const { data, error } = await db.from('users')
    .select(safeProfileFieldsForGateway())
    .eq('auth_id', authUserId)
    .maybeSingle();
  if (error || !data) return null;
  const joined = Array.isArray(data.user_groups) ? data.user_groups[0] : data.user_groups;
  const actor: MakeGatewayActor = { ...data, group: joined || null };
  return actorIsActive(actor) ? actor : null;
}

async function getOwnedOrderIds(db: any, actor: MakeGatewayActor): Promise<number[]> {
  let query = db.from('make_orders').select('id');
  if (actorIsFactory(actor)) {
    query = query.eq('is_approved', true).or('amount_due.lte.0,admin_approval_status.eq.approved');
  } else if (!actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'read_all_make_orders')) {
    query = query.eq('salesman_id', actor.id);
  }
  const { data, error } = await query.limit(2000);
  if (error) throw error;
  return (data || []).map((row: any) => Number(row.id)).filter((id: number) => Number.isFinite(id));
}

async function getOwnedRequestIds(db: any, actor: MakeGatewayActor): Promise<number[]> {
  const { data, error } = await db.from('make_costing_requests').select('id').eq('requested_by', actor.id).limit(2000);
  if (error) throw error;
  return (data || []).map((row: any) => Number(row.id)).filter((id: number) => Number.isFinite(id));
}

async function applyActorScope(query: any, table: string, actor: MakeGatewayActor, db: any, authUserId: string): Promise<{ query: any }> {
  // PostgREST builders are thenable. Returning one directly from an async
  // function executes it immediately and resolves to a plain result object.
  // Wrap the builder so callers can await the async scope lookup without
  // triggering the database request before result bounds are applied.
  const scoped = (builder: any): { query: any } => ({ query: builder });
  if (table === 'users' && !actorIsAdmin(actor) && !actorHas(actor, 'manage_users')) return scoped(query.eq('auth_id', authUserId));
  if (table === 'user_groups') return scoped(query);
  if (table === 'make_orders') {
    if (actorIsSalesman(actor) && !actorIsAdmin(actor) && !actorHas(actor, 'read_all_make_orders')) return scoped(query.eq('salesman_id', actor.id));
    if (actorIsFactory(actor) && !actorIsAdmin(actor)) return scoped(query.eq('is_approved', true).or('amount_due.lte.0,admin_approval_status.eq.approved'));
    if (!actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'read_all_make_orders')) return scoped(query.eq('salesman_id', actor.id));
    return scoped(query);
  }
  if (ORDER_CHILDREN.has(table) && !actorIsAdmin(actor) && !actorIsDesigner(actor)) {
    const ids = await getOwnedOrderIds(db, actor);
    return scoped(query.in('order_id', ids.length ? ids : [-1]));
  }
  if (table === 'make_costing_requests' && !actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'read_all_make_costing_requests')) {
    return scoped(query.eq('requested_by', actor.id));
  }
  if (table === 'make_costing_request_items' && !actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'read_all_make_costing_requests')) {
    const ids = await getOwnedRequestIds(db, actor);
    return scoped(query.in('request_id', ids.length ? ids : [-1]));
  }
  return scoped(query);
}

async function validateMutationScope(db: any, table: string, operation: string, calls: any[], payload: any, actor: MakeGatewayActor): Promise<void> {
  const rows = payloadRows(payload);

  const verifyOrderAccess = async (orderId: unknown): Promise<any> => {
    const numericId = Number(orderId);
    if (!Number.isInteger(numericId) || numericId <= 0) throw new Error('A valid order reference is required.');
    const { data, error } = await db.from('make_orders')
      .select('id,salesman_id,is_approved,amount_due,admin_approval_status')
      .eq('id', numericId).maybeSingle();
    if (error || !data) throw new Error('The referenced order could not be verified.');
    if (actorIsAdmin(actor) || actorIsDesigner(actor)) return data;
    if (actorIsFactory(actor)) {
      if (data.is_approved !== true || !(Number(data.amount_due || 0) <= 0 || data.admin_approval_status === 'approved')) {
        throw new Error('Production staff can access only approved orders cleared for production.');
      }
      return data;
    }
    if (Number(data.salesman_id) !== actor.id) throw new Error('You may only change orders assigned to your account.');
    return data;
  };
  const assertOrderReadyForSalesApproval = async (order: any): Promise<void> => {
    if (!actorIsAdmin(actor) && !['awaiting_sales_approval', 'priced', 'modification_pending_approval'].includes(String(order.approval_status || '').toLowerCase())) {
      throw new Error('The order must be priced and awaiting salesperson approval before it can be approved.');
    }
    const finalPrice = Number(order.final_price ?? order.sale_price);
    if (!Number.isFinite(finalPrice) || finalPrice <= 0) throw new Error('The order needs a valid designer sale price before approval.');
    if (!actorIsAdmin(actor) && Number(order.cost_price || 0) > finalPrice) throw new Error('The sale price is below the authorized order cost; request administrator review.');
    const { data: payments, error: paymentError } = await db.from('make_order_payments')
      .select('amount').eq('order_id', order.id).limit(GATEWAY_MAX_MUTATION_ROWS + 1);
    if (paymentError) throw paymentError;
    if ((payments || []).length > GATEWAY_MAX_MUTATION_ROWS) throw new Error('Too many payment entries to safely verify this order.');
    const received = (payments || []).reduce((sum: number, payment: any) => sum + Math.max(0, Number(payment.amount) || 0), 0);
    const actualDue = Math.max(0, Math.round((finalPrice - received + Number.EPSILON) * 100) / 100);
    if (actualDue > 0 && !(actorIsAdmin(actor) && order.admin_approval_status === 'approved')) {
      throw new Error('An order with a due balance needs authorized administrator approval.');
    }
  };
  const targetValues = (): { column: string; values: unknown[] } => {
    const targetColumns = new Set(['id', 'order_id', 'request_id', 'product_id']);
    const target = calls.find(call =>
      (call.method === 'eq' && targetColumns.has(String(call.args?.[0]))) ||
      (call.method === 'in' && targetColumns.has(String(call.args?.[0])) && Array.isArray(call.args?.[1]) && call.args[1].length > 0)
    );
    if (!target) throw new Error('The target rows could not be verified.');
    return { column: String(target.args[0]), values: target.method === 'in' ? target.args[1] : [target.args[1]] };
  };
  const verifyExistingTargets = async (select: string): Promise<any[]> => {
    const target = targetValues();
    let query = db.from(table).select(select).limit(GATEWAY_MAX_MUTATION_ROWS + 1);
    query = target.values.length > 1 || calls.some(call => call.method === 'in' && call.args?.[0] === target.column)
      ? query.in(target.column, target.values)
      : query.eq(target.column, target.values[0]);
    const { data, error } = await query;
    if (error) throw error;
    const found = data || [];
    if (!found.length || found.length > GATEWAY_MAX_MUTATION_ROWS) throw new Error('The target rows could not be verified or exceed the safe mutation limit.');
    return found;
  };

  if (table === 'make_orders' && operation === 'insert') {
    for (const row of rows) {
      if (!actorIsAdmin(actor)) {
        if (row.salesman_id !== null && row.salesman_id !== undefined && Number(row.salesman_id) !== actor.id) throw new Error('An order may only be created for the signed-in salesperson.');
        row.salesman_id = actor.id;
        // Non-administrator orders always begin in the designer review queue.
        // This prevents a client from skipping designer pricing or salesperson approval.
        row.status = 'Pending Approval';
        row.is_approved = false;
        row.approval_status = 'awaiting_designer';
        row.approved_version = null;
        row.approved_by = null;
        row.approved_at = null;
        row.admin_approval_status = 'none';
        row.money_received = 0;
        row.amount_due = 0;
        row.payment_status = 'unpaid';
        row.production_hold = false;
        row.hold_reason = null;
      }
    }
  }
  if (table === 'make_orders' && (operation === 'update' || operation === 'delete')) {
    const targets = await verifyExistingTargets('id,salesman_id,is_approved,amount_due,admin_approval_status');
    for (const target of targets) await verifyOrderAccess(target.id);
  }
  if (table === 'make_orders' && operation === 'update') {
    const changesApproval = rows.some(row => row.is_approved === true || row.approval_status === 'sales_approved' ||
      row.approved_version !== undefined && row.approved_version !== null ||
      row.approved_by !== undefined && row.approved_by !== null ||
      row.approved_at !== undefined && row.approved_at !== null);
    if (changesApproval) {
      const targets = await verifyExistingTargets('id,salesman_id,amount_due,admin_approval_status,approval_status,final_price,sale_price,cost_price,current_version');
      if (targets.length !== 1) throw new Error('Order approval must target exactly one order.');
      const order = targets[0];
      if (!actorIsAdmin(actor) && Number(order.salesman_id) !== actor.id) throw new Error('Only the order owner can approve this order.');
      await assertOrderReadyForSalesApproval(order);
      // Approval identity and revision are server facts, not client supplied
      // audit metadata. Keep the request compatible with older clients while
      // replacing these values with the verified actor and current version.
      const actorName = actor.full_name || actor.username || `staff-${actor.id}`;
      for (const row of rows) {
        row.status = 'Placed';
        row.approval_status = 'sales_approved';
        row.is_approved = true;
        row.approved_version = Number(order.current_version || 1);
        row.approved_by = actorName;
        row.approved_at = new Date().toISOString();
      }
    }
  }
  if (table === 'make_orders' && operation === 'update') {
    const actorName = actor.full_name || actor.username || `staff-${actor.id}`;
    const now = new Date().toISOString();
    for (const row of rows) {
      if (row.admin_approval_status === 'pending') {
        row.admin_approval_requested_by = actorName;
        row.admin_approval_requested_at = now;
      }
      if (row.admin_approval_status === 'approved' || row.admin_approval_status === 'rejected') {
        row.admin_approval_decision_by = actorName;
        row.admin_approval_decision_at = now;
      }
    }
  }
  if (table === 'make_costing_requests' && operation === 'insert') {
    for (const row of rows) {
      if (!actorIsAdmin(actor)) {
        if (row.requested_by !== null && row.requested_by !== undefined && Number(row.requested_by) !== actor.id) throw new Error('A costing request can only be created for the signed-in staff account.');
        row.requested_by = actor.id;
      }
    }
  }
  if (table === 'make_costing_requests' && (operation === 'update' || operation === 'delete') && !actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'price_make_costing_request')) {
    const targets = await verifyExistingTargets('id,requested_by');
    if (targets.some(target => Number(target.requested_by) !== actor.id)) throw new Error('You may only change costing requests created by your account.');
  }
  if (table === 'make_costing_request_items') {
    if (operation === 'insert') {
      for (const row of rows) {
        const { data, error } = await db.from('make_costing_requests').select('id,requested_by').eq('id', row.request_id).maybeSingle();
        if (error || !data) throw new Error('The costing request item parent could not be verified.');
        if (!actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'price_make_costing_request') && Number(data.requested_by) !== actor.id) throw new Error('You may only add items to your own costing request.');
      }
    } else if ((operation === 'update' || operation === 'delete') && !actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorHas(actor, 'price_make_costing_request')) {
      const targets = await verifyExistingTargets('id,request_id');
      for (const target of targets) {
        const { data, error } = await db.from('make_costing_requests').select('requested_by').eq('id', target.request_id).maybeSingle();
        if (error || !data || Number(data.requested_by) !== actor.id) throw new Error('You may only change items in your own costing request.');
      }
    }
  }
  if (ORDER_CHILDREN.has(table)) {
    if (operation === 'insert') {
      for (const row of rows) {
        const order = await verifyOrderAccess(row.order_id);
        if (table === 'make_order_approvals') {
          const approvalOrder = await db.from('make_orders')
            .select('id,salesman_id,amount_due,admin_approval_status,approval_status,final_price,sale_price,cost_price,current_version')
            .eq('id', order.id).maybeSingle();
          if (approvalOrder.error || !approvalOrder.data) throw new Error('The order approval target could not be verified.');
          if (Number(row.version_number) !== Number(approvalOrder.data.current_version)) throw new Error('The approval audit version does not match the current order version.');
          if (row.action === 'approved') {
            if (!actorIsAdmin(actor) && Number(approvalOrder.data.salesman_id) !== actor.id) throw new Error('Only the order owner can approve this order.');
            await assertOrderReadyForSalesApproval(approvalOrder.data);
          }
        }
      }
    } else if (operation === 'update' || operation === 'delete') {
      const targets = await verifyExistingTargets('id,order_id');
      for (const target of targets) await verifyOrderAccess(target.order_id);
    }
  }
  if (table === 'make_order_versions' && operation === 'insert') {
    for (const row of rows) {
      const order = await verifyOrderAccess(row.order_id);
      const { data, error } = await db.from('make_orders')
        .select('id,salesman_id,current_version,admin_approval_status,approval_status,final_price,sale_price,cost_price')
        .eq('id', order.id).maybeSingle();
      if (error || !data) throw new Error('The order version target could not be verified.');
      if (Number(row.version_number) !== Number(data.current_version || 1)) throw new Error('The snapshot version does not match the current order version.');
      if (actorIsSalesman(actor) && !actorIsAdmin(actor)) {
        if (Number(data.salesman_id) !== actor.id) throw new Error('Only the order owner can approve this order.');
        await assertOrderReadyForSalesApproval(data);
        const [{ data: canonicalOrder, error: orderError }, { data: items, error: itemsError }] = await Promise.all([
          db.from('make_orders').select('*').eq('id', data.id).maybeSingle(),
          db.from('make_order_items').select('*').eq('order_id', data.id).order('id', { ascending: true }).limit(GATEWAY_MAX_RESULT_ROWS),
        ]);
        if (orderError || !canonicalOrder || itemsError) throw new Error('The order snapshot could not be generated from verified database records.');
        row.snapshot = { order: canonicalOrder, items: items || [], timestamp: new Date().toISOString() };
      }
    }
  }
  if (table === 'make_order_items' && operation === 'insert' && actorIsSalesman(actor) && !actorIsAdmin(actor)) {
    for (const row of rows) {
      const quantity = Number(row.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10000) throw new Error('Order item quantity must be a whole number between 1 and 10,000.');
      if (!row.product_id) {
        const salePrice = row.item_sale_price === null || row.item_sale_price === undefined || row.item_sale_price === ''
          ? null
          : Number(row.item_sale_price);
        if (salePrice !== null && (!Number.isFinite(salePrice) || salePrice < 0)) throw new Error('Custom item sale price must be a valid non-negative amount.');
        if (Number(row.discount_value || 0) > 0 || Number(row.discount_amount || 0) > 0) throw new Error('Discounts are not permitted on custom or non-catalog items.');
        // Sales staff may place non-catalog requests for designer review. They
        // cannot set the eventual cost; the designer supplies the price later.
        row.item_cost_price = 0;
        row.max_discount_type = null;
        row.max_discount_value = null;
        row.discount_type = null;
        row.discount_value = 0;
        row.discount_amount = 0;
        row.final_item_price = salePrice === null ? null : Math.round((salePrice * quantity + Number.EPSILON) * 100) / 100;
        continue;
      }
      const { data, error } = await db.from('make_products').select('product_name,cost_price,sale_price,max_discount_type,max_discount_value').eq('id', row.product_id).maybeSingle();
      if (error || !data) throw new Error('The catalog product could not be verified for order placement.');
      const listPrice = Math.max(0, Number(data.sale_price) || 0);
      const limitType = data.max_discount_type === 'amount' ? 'amount' : 'percent';
      const limitValue = Math.max(0, Number(data.max_discount_value) || 0);
      const discountValue = Math.max(0, Number(row.discount_value) || 0);
      const discountType = row.discount_type === 'amount' ? 'amount' : 'percent';
      const discountAmount = discountType === 'amount' ? discountValue : Math.round((listPrice * discountValue / 100 + Number.EPSILON) * 100) / 100;
      const maxDiscountAmount = limitType === 'amount' ? limitValue : Math.round((listPrice * Math.min(limitValue, 100) / 100 + Number.EPSILON) * 100) / 100;
      if (discountAmount > maxDiscountAmount + 0.001 || discountAmount > listPrice + 0.001) throw new Error('The requested discount exceeds the catalog product limit.');
      row.product_name = data.product_name;
      row.item_cost_price = data.cost_price;
      row.item_sale_price = data.sale_price;
      row.max_discount_type = limitType;
      row.max_discount_value = limitValue;
      row.discount_type = discountValue > 0 ? discountType : null;
      row.discount_value = discountValue;
      row.discount_amount = Math.round((discountAmount * quantity + Number.EPSILON) * 100) / 100;
      row.final_item_price = Math.max(0, Math.round(((listPrice * quantity - discountAmount * quantity) + Number.EPSILON) * 100) / 100);
    }
  }
  if (table === 'make_order_payments' && operation === 'insert') {
    for (const row of rows) {
      const amount = Number(row.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Payment amount must be greater than zero.');
    }
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return reject('Only POST requests are supported.', 405, 'METHOD_NOT_ALLOWED');
  const rawLength = Number(request.headers.get('content-length') || 0);
  if (rawLength > MAX_REQUEST_BYTES) return reject('Request is too large.', 413, 'PAYLOAD_TOO_LARGE');

  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return reject('A signed-in staff session is required.', 401, 'AUTH_REQUIRED');

  let payload: any;
  try {
    const text = await readLimitedBody(request, MAX_REQUEST_BYTES);
    if (text === null) return reject('Request is too large or empty.', 413, 'PAYLOAD_TOO_LARGE');
    payload = JSON.parse(text);
  } catch {
    return reject('Invalid JSON request.', 400, 'INVALID_REQUEST');
  }
  const table = typeof payload?.table === 'string' ? payload.table : '';
  const calls = Array.isArray(payload?.calls) ? payload.calls : null;
  if (!GATEWAY_TABLES.has(table) || !calls || calls.length > GATEWAY_MAX_QUERY_CALLS || calls.some((call: any) => !call || !ALLOWED_CALLS.has(call.method) || !Array.isArray(call.args))) {
    return reject('The requested table or query operation is not supported.', 400, 'INVALID_QUERY');
  }
  if (!calls.some((call: any) => call.method === 'select' || MUTATIONS.has(call.method))) return reject('A select or mutation operation is required.', 400, 'INVALID_QUERY');
  const queryError = validateGatewayQuery(table, calls);
  if (queryError) return reject(queryError, 400, 'INVALID_QUERY');

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = keyFromEnvironment(['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY'], 'SUPABASE_SECRET_KEYS');
  const publicKey = keyFromEnvironment(['SUPABASE_ANON_KEY', 'SUPABASE_PUBLISHABLE_KEY'], 'SUPABASE_PUBLISHABLE_KEYS');
  if (!url || !serviceKey || !publicKey) return reject('Cloud database gateway is not configured.', 503, 'GATEWAY_UNAVAILABLE');

  const authClient = createClient(url, publicKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) return reject('The staff session is invalid or expired.', 401, 'INVALID_SESSION');
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const actor = await resolveActor(db, authData.user.id);
  if (!actor) return reject('This Supabase account is not linked to an active LE-SOFT staff profile.', 403, 'STAFF_PROFILE_NOT_LINKED');

  const mutationCall = calls.find((call: any) => MUTATIONS.has(call.method));
  const operation = mutationCall?.method || 'read';
  const payloadData = mutationCall?.args?.[0];
  const authorization = authorizeGatewayOperation(actor, table, operation as any, payloadData);
  if (!authorization.allowed) return reject(authorization.reason || 'This operation is not permitted.');
  const mutationPayloadError = mutationCall ? validateGatewayMutationPayload(table, operation, payloadData) : null;
  if (mutationPayloadError) return reject(mutationPayloadError, 400, 'INVALID_MUTATION');
  const fieldError = mutationCall ? deniedWriteFields(table, operation, fieldsOf(payloadData), payloadData, actor) : null;
  if (fieldError) return reject(fieldError);

  if (mutationCall) {
    const { data: lease, error: leaseErr } = await db
      .from('cluster_failover_leases')
      .select('active_primary, cluster_status, failover_epoch, lease_holder, lease_expires_at, max_duration_seconds')
      .eq('id', 'active_lease')
      .maybeSingle();

    if (leaseErr) {
      console.error('make-data-gateway lease query error', leaseErr);
      return reject('Unable to verify cluster failover lease authority.', 503, 'LEASE_CHECK_FAILED');
    }

    const requestEpoch = request.headers.get('x-failover-epoch');
    const leaseCheck = evaluateFailoverLease(lease, requestEpoch);
    if (!leaseCheck.allowed) {
      return reject(leaseCheck.reason!, 409, leaseCheck.code!);
    }
  }

  try {
    await validateMutationScope(db, table, operation, calls, payloadData, actor);
    if (mutationCall) mutationCall.args[0] = stampActorFields(table, operation, payloadData, actor);
    let query = applyCalls(db, table, calls);
    // Inserts are ownership-checked from their parent records before this
    // request. PostgREST filters on INSERT are ambiguous across versions and
    // can silently turn a valid RETURNING clause into an empty response.
    if (operation !== 'insert') query = (await applyActorScope(query, table, actor, db, authData.user.id)).query;
    // Only SELECT builders support a result-window limit. PostgREST mutation
    // builders have different methods; writes are already bounded by the
    // validated payload row count and mandatory target filters.
    if (operation === 'read' && !calls.some((call: any) => call.method === 'limit' || call.method === 'range')) {
      query = query.limit(GATEWAY_MAX_RESULT_ROWS);
    }
    const result = await query;
    if (result.error) {
      console.error('make-data-gateway database error', result.error.code || result.error.name || 'unknown');
      return json({ error: { code: result.error.code || 'DATABASE_ERROR', message: result.error.message || 'Database request failed.' } }, 400);
    }
    const responseBody = JSON.stringify({ data: sanitizeGatewayRow(table, result.data, actor), count: result.count ?? null });
    if (new TextEncoder().encode(responseBody).byteLength > MAX_RESPONSE_BYTES) return reject('The database response is too large. Narrow the query and try again.', 413, 'RESPONSE_TOO_LARGE');
    return new Response(responseBody, { status: 200, headers: cors });
  } catch (error: any) {
    console.warn('make-data-gateway request denied', error?.name || 'Error');
    return reject(error?.message || 'The database request could not be completed.');
  }
});
