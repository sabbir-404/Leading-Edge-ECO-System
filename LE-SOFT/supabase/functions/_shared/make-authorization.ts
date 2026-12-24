export interface MakeGatewayActor {
  id: number;
  username?: string | null;
  full_name?: string | null;
  role?: string | null;
  is_active?: number | boolean | string | null;
  group?: {
    name?: string | null;
    is_active?: number | boolean | string | null;
    permissions?: Record<string, unknown> | null;
  } | null;
}

const ADMIN_ROLES = new Set(['admin', 'superadmin', 'manager']);
const DESIGNER_ROLES = new Set(['furniture_designer', 'furniture designer', 'designer', 'make_designer']);
const SALESMAN_ROLES = new Set(['salesman', 'salesperson', 'sales']);
const FACTORY_ROLES = new Set(['factory_manager', 'factory manager', 'factory', 'operator', 'production']);
const GLOBAL_ATTRIBUTE_TABLES = new Set([
  'make_product_categories',
  'make_product_specifications',
  'make_product_sizes',
  'make_product_colors',
  'make_product_category_links',
  'make_product_specification_links',
  'make_product_size_links',
  'make_product_color_links',
  'make_product_images',
]);
const ORDER_CHILD_TABLES = new Set([
  'make_order_items', 'make_order_parts', 'make_order_payments', 'make_order_updates',
  'make_order_versions', 'make_order_approvals', 'make_order_alteration_log',
]);
const COSTING_CHILD_TABLES = new Set(['make_costing_request_items']);

export const GATEWAY_TABLES = new Set([
  'users', 'user_groups',
  'make_products', 'make_product_categories', 'make_product_specifications',
  'make_product_sizes', 'make_product_colors', 'make_product_category_links',
  'make_product_specification_links', 'make_product_size_links', 'make_product_color_links',
  'make_product_images', 'make_costing_requests', 'make_costing_request_items',
  'make_orders', 'make_order_items', 'make_order_parts', 'make_order_payments',
  'make_order_updates', 'make_order_versions', 'make_order_approvals',
  'make_order_alteration_log',
]);

export const GATEWAY_MAX_QUERY_CALLS = 80;
export const GATEWAY_MAX_RESULT_ROWS = 1000;
export const GATEWAY_MAX_MUTATION_ROWS = 100;

// Explicit write allowlists are kept in source so PostgREST's service-role
// client cannot turn an authenticated request into arbitrary table writes.
// `id` is intentionally excluded from every list; sequences own row IDs.
const MUTABLE_COLUMNS: Record<string, Set<string>> = Object.fromEntries([
  ['users', 'username full_name role group_id email phone is_active created_at auth_id is_online device_type last_active_at'],
  ['user_groups', 'name description permissions created_at is_active'],
  ['make_products', 'product_code product_name description main_image is_active created_by created_at updated_at category category_id cost_price sale_price max_discount_type max_discount_value blueprint_url size_id requestion_item_id product_drawing_url'],
  ['make_product_categories', 'name code description is_active created_at'],
  ['make_product_specifications', 'product_id spec_code spec_name spec_details is_active created_at image_url updated_at'],
  ['make_product_sizes', 'product_id spec_id size_label length width height diameter unit is_active created_at'],
  ['make_product_colors', 'product_id spec_id color_name color_code image_url is_active created_at updated_at'],
  ['make_product_category_links', 'product_id category_id created_at'],
  ['make_product_specification_links', 'product_id spec_id created_at'],
  ['make_product_size_links', 'product_id size_id created_at'],
  ['make_product_color_links', 'product_id color_id created_at'],
  ['make_product_images', 'product_id spec_id color_id image_url is_primary sort_order'],
  ['make_costing_requests', 'request_number requested_by requester_name customer_name customer_phone remarks file_urls status created_at updated_at'],
  ['make_costing_request_items', 'request_id item_name quantity cost_price sale_price blueprint_url product_image product_id status designer_notes created_at updated_at product_name product_code remarks file_urls product_drawing_url specifications sizes colors max_discount_type max_discount_value category_id'],
  ['make_orders', 'furniture_name description quantity designer_name status priority created_at updated_at pdf_urls salesman_id is_approved delivery_date bill_id bill_item_id custom_price custom_details order_number customer_name customer_phone customer_email delivery_address shipping_address location_landmark receiver_name receiver_phone target_delivery_date requested_delivery_date special_instructions cost_price sale_price current_version approval_status approved_version approved_by approved_at rejection_reason salesperson_name customer_id invoice_attachment_urls current_stage discount_type discount_value discount_amount final_price money_received amount_due payment_status production_hold hold_reason admin_approval_status admin_approval_requested_by admin_approval_requested_at admin_approval_decision_by admin_approval_decision_at admin_approval_notes factory_manager_id factory_manager_name current_stage_photo reference_bill_no target_delivery_days created_by delivery_city attachment_url total_price salesperson_wp_id'],
  ['make_order_items', 'order_id product_id spec_id size_id color_id product_name spec_name size_label color_name quantity salesperson_note item_cost_price item_sale_price is_customized custom_dimensions created_at spec_details custom_size dimensions_text max_discount_type max_discount_value discount_type discount_value discount_amount final_item_price technical_drawing_url pdf_urls designer_notes requestion_item_id'],
  ['make_order_parts', 'order_id part_name dimensions sort_order created_at length width height notes'],
  ['make_order_payments', 'order_id amount payment_method reference notes received_by created_at'],
  ['make_order_updates', 'order_id status note updated_by created_at stage photo_url photo_urls actor_name actor_role'],
  ['make_order_versions', 'order_id version_number status cost_price sale_price changed_by changes_diff version_notes created_at snapshot created_by user_role change_reason'],
  ['make_order_approvals', 'order_id version_number action acted_by user_role notes_or_reason created_at'],
  ['make_order_alteration_log', 'order_id altered_by user_role field_name old_value new_value altered_at order_number action_type reason'],
].map(([table, columns]) => [table, new Set(columns.split(' '))]));

export function validateGatewayMutationPayload(table: string, operation: string, payload: unknown): string | null {
  if (!['insert', 'update', 'upsert', 'delete'].includes(operation)) return null;
  if (operation === 'delete') return null;
  const rows = Array.isArray(payload) ? payload : [payload];
  if (!rows.length || rows.length > GATEWAY_MAX_MUTATION_ROWS) {
    return `A mutation must contain between 1 and ${GATEWAY_MAX_MUTATION_ROWS} rows.`;
  }
  const allowed = MUTABLE_COLUMNS[table];
  if (!allowed) return 'This table does not support writes through the staff gateway.';
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return 'Mutation rows must be JSON objects.';
    const fields = Object.keys(row as Record<string, unknown>);
    if (!fields.length) return 'Mutation rows cannot be empty.';
    const invalid = fields.find(field => !allowed.has(field));
    if (invalid) return `The field ${invalid} is not writable through the staff gateway.`;
  }
  return null;
}

export function validateGatewayQuery(
  table: string,
  calls: Array<{ method: string; args: unknown[] }>,
): string | null {
  const mutations = calls.filter(call => ['insert', 'update', 'upsert', 'delete'].includes(call.method));
  if (calls.length > GATEWAY_MAX_QUERY_CALLS) return 'The request contains too many query operations.';
  if (mutations.length > 1) return 'A request may contain only one database mutation.';
  for (const call of calls) {
    if (call.args.length > 8) return 'A query operation has too many arguments.';
    if (call.method === 'limit') {
      const limit = Number(call.args[0]);
      if (!Number.isInteger(limit) || limit < 0 || limit > GATEWAY_MAX_RESULT_ROWS) {
        return `Query limits must be between 0 and ${GATEWAY_MAX_RESULT_ROWS}.`;
      }
    }
    if (call.method === 'range') {
      const from = Number(call.args[0]);
      const to = Number(call.args[1]);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to - from >= GATEWAY_MAX_RESULT_ROWS) {
        return `Query ranges are limited to ${GATEWAY_MAX_RESULT_ROWS} rows.`;
      }
    }
  }
  const mutation = mutations[0];
  if (!mutation || !['update', 'delete'].includes(mutation.method)) return null;
  const targetColumns: Record<string, Set<string>> = {
    users: new Set(['id']),
    user_groups: new Set(['id']),
    make_products: new Set(['id']),
    make_costing_requests: new Set(['id']),
    make_costing_request_items: new Set(['id', 'request_id']),
    make_orders: new Set(['id']),
    make_order_items: new Set(['id', 'order_id']),
    make_order_parts: new Set(['id', 'order_id']),
    make_order_payments: new Set(['id', 'order_id']),
    make_order_updates: new Set(['id', 'order_id']),
    make_order_versions: new Set(['id', 'order_id']),
    make_order_approvals: new Set(['id', 'order_id']),
    make_order_alteration_log: new Set(['id', 'order_id']),
  };
  const columns = targetColumns[table] || new Set(['id', 'product_id']);
  const hasTarget = calls.some(call => {
    if (call.method === 'eq') return columns.has(String(call.args[0])) && call.args[1] !== null && call.args[1] !== undefined;
    if (call.method === 'in') return columns.has(String(call.args[0])) && Array.isArray(call.args[1]) && call.args[1].length > 0 && call.args[1].length <= GATEWAY_MAX_RESULT_ROWS;
    return false;
  });
  return hasTarget ? null : 'Updates and deletions must include a specific row or bounded row list.';
}

export function normalizeRole(actor: MakeGatewayActor): string {
  return String(actor.role || actor.group?.name || '').trim().toLowerCase();
}

export function actorIsActive(actor: MakeGatewayActor): boolean {
  const active = (value: unknown) => ![false, 0, '0', 'false', null, undefined].includes(value as never);
  // Some legacy administrator profiles have no group row. A missing group is
  // not an inactive group; explicit inactive flags on either record still fail closed.
  return active(actor.is_active) && (actor.group?.is_active == null || active(actor.group.is_active));
}

export function actorIsAdmin(actor: MakeGatewayActor): boolean {
  const role = normalizeRole(actor);
  const group = String(actor.group?.name || '').trim().toLowerCase();
  return ADMIN_ROLES.has(role) || ['admin', 'administrator', 'super admin', 'superadmin'].includes(group);
}

export function actorHas(actor: MakeGatewayActor, key: string): boolean {
  return actor.group?.permissions?.[key] === true;
}

function payloadFields(payload: unknown): string[] {
  const rows = Array.isArray(payload) ? payload : [payload];
  return [...new Set(rows.flatMap(row => row && typeof row === 'object' && !Array.isArray(row)
    ? Object.keys(row as Record<string, unknown>)
    : []))];
}

function payloadRows(payload: unknown): Record<string, unknown>[] {
  const rows = Array.isArray(payload) ? payload : [payload];
  return rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row));
}

function actorCanManageUsers(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorHas(actor, 'manage_users');
}

export function actorIsDesigner(actor: MakeGatewayActor): boolean {
  return DESIGNER_ROLES.has(normalizeRole(actor)) || ['furniture designer', 'designer'].includes(String(actor.group?.name || '').toLowerCase());
}

export function actorIsSalesman(actor: MakeGatewayActor): boolean {
  return SALESMAN_ROLES.has(normalizeRole(actor)) || String(actor.group?.name || '').toLowerCase() === 'salesman';
}

export function actorIsFactory(actor: MakeGatewayActor): boolean {
  return FACTORY_ROLES.has(normalizeRole(actor)) || String(actor.group?.name || '').toLowerCase().trim() === 'factory manager';
}

export function canViewCost(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorIsDesigner(actor) || actorHas(actor, 'view_product_cost_price');
}

export function canViewSale(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorIsDesigner(actor) || actorHas(actor, 'view_product_sale_price');
}

export function canViewBlueprint(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorIsDesigner(actor) || actorIsFactory(actor) || actorHas(actor, 'view_product_blueprint');
}

export function canViewProductDrawing(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorIsDesigner(actor) || !actorIsFactory(actor) && actorHas(actor, 'view_product_drawing');
}

export function canViewFactoryPhotos(actor: MakeGatewayActor): boolean {
  return actorIsAdmin(actor) || actorIsDesigner(actor) || actorIsFactory(actor) || actorHas(actor, 'view_make_factory_photos');
}

export function authorizeGatewayTimelineWrite(
  actor: MakeGatewayActor,
  payload: unknown,
): { allowed: boolean; reason?: string } {
  const fields = payloadFields(payload);
  if (!fields.includes('status') && !fields.includes('stage')) {
    return { allowed: false, reason: 'An order timeline entry must include a status or production stage.' };
  }

  const includesProductionData = fields.some(field => ['stage', 'photo_url', 'photo_urls'].includes(field));
  if (includesProductionData) {
    const canAdvanceStage = actorIsAdmin(actor) || actorHas(actor, 'update_make_production_stage');
    return {
      allowed: canAdvanceStage,
      reason: 'Production stage and photo updates require production-stage permission.',
    };
  }

  const canWriteWorkflowTimeline = actorIsAdmin(actor) ||
    actorHas(actor, 'write_make') ||
    actorHas(actor, 'approve_make_order') ||
    actorHas(actor, 'make_record_payment') ||
    actorHas(actor, 'request_make_production_approval') ||
    actorHas(actor, 'update_make_production_stage') ||
    actorIsDesigner(actor) && (actorHas(actor, 'price_make_costing_request') || actorHas(actor, 'alter_make'));

  return {
    allowed: canWriteWorkflowTimeline,
    reason: 'Order timeline updates require permission for the related order workflow.',
  };
}

function orderApprovalTransitionAllowed(actor: MakeGatewayActor, payload: unknown): { allowed: boolean; reason?: string } {
  const admin = actorIsAdmin(actor);
  const canApprove = admin || actorHas(actor, 'approve_make_order');
  const canDesignerReview = admin || actorIsDesigner(actor) && (
    actorHas(actor, 'set_make_cost_price') || actorHas(actor, 'set_make_sale_price') || actorHas(actor, 'alter_make')
  );
  const rows = payloadRows(payload);
  const asksSalesApproval = rows.some(row => row.is_approved === true || row.approval_status === 'sales_approved' ||
    row.approved_version !== undefined && row.approved_version !== null ||
    row.approved_by !== undefined && row.approved_by !== null ||
    row.approved_at !== undefined && row.approved_at !== null);
  if (asksSalesApproval && !canApprove) {
    return { allowed: false, reason: 'Order approval permission is required.' };
  }

  const asksDesignerReview = rows.some(row =>
    ['awaiting_designer', 'awaiting_sales_approval', 'priced', 'modification_pending_approval'].includes(String(row.approval_status || '').toLowerCase()) ||
    row.is_approved === false ||
    Object.prototype.hasOwnProperty.call(row, 'approved_version') && row.approved_version === null
  );
  if (asksDesignerReview && !canDesignerReview) {
    return { allowed: false, reason: 'Designer review and pricing permission is required for this order transition.' };
  }

  const cancelsOrder = rows.some(row =>
    ['cancelled', 'canceled'].includes(String(row.approval_status || '').trim().toLowerCase()) ||
    ['cancelled', 'canceled'].includes(String(row.status || '').trim().toLowerCase()) ||
    ['cancelled', 'canceled'].includes(String(row.current_stage || '').trim().toLowerCase())
  );
  if (cancelsOrder) {
    return { allowed: false, reason: 'Order cancellation is disabled on the cloud gateway; use the authoritative TrueNAS atomic cancellation RPC.' };
  }

  return { allowed: true };
}

export function authorizeGatewayOperation(
  actor: MakeGatewayActor,
  table: string,
  operation: 'read' | 'insert' | 'update' | 'upsert' | 'delete',
  payload?: unknown,
): { allowed: boolean; reason?: string } {
  if (!actorIsActive(actor)) return { allowed: false, reason: 'Staff account or access group is inactive.' };
  if (!GATEWAY_TABLES.has(table)) return { allowed: false, reason: 'Table is not available through the staff data gateway.' };
  if (operation === 'upsert' && !GLOBAL_ATTRIBUTE_TABLES.has(table)) {
    return { allowed: false, reason: 'Upsert is available only for designer-managed global product attributes.' };
  }

  const admin = actorIsAdmin(actor);
  const designer = actorIsDesigner(actor);
  const salesman = actorIsSalesman(actor);
  const factory = actorIsFactory(actor);
  const canReadMake = admin || designer || salesman || factory || actorHas(actor, 'read_make');
  const canManageUsers = admin || actorHas(actor, 'manage_users');
  const canManageGroups = admin || actorHas(actor, 'manage_groups');
  const canManageCatalog = admin || designer && actorHas(actor, 'write_make_catalog');
  const canManageAttributes = admin || actorHas(actor, 'manage_global_product_attributes');
  const canCreateRequest = admin || actorHas(actor, 'create_make_costing_request');
  const canReadRequests = admin || actorHas(actor, 'read_make_costing_requests');
  const canPriceRequest = admin || designer && actorHas(actor, 'price_make_costing_request');
  const canDeleteRequest = admin || actorHas(actor, 'delete_make_costing_request');
  const canPlaceOrder = admin || actorHas(actor, 'write_make');
  const canApproveOrder = admin || actorHas(actor, 'approve_make_order');
  const canRecordPayment = admin || actorHas(actor, 'make_record_payment');
  const canAdvanceStage = admin || actorHas(actor, 'update_make_production_stage');

  if (table === 'users') {
    if (operation === 'read') return { allowed: canManageUsers || actor.id > 0 };
    return { allowed: canManageUsers, reason: 'Only staff with user-management permission can change staff profiles.' };
  }
  if (table === 'user_groups') {
    if (operation === 'read') return { allowed: canManageGroups || canManageUsers || canReadMake };
    return { allowed: canManageGroups, reason: 'Only staff with group-management permission can change access groups.' };
  }
  if (operation === 'read') {
    if (table.startsWith('make_product_') || table === 'make_products') {
      return { allowed: admin || designer || salesman || factory || actorHas(actor, 'read_make_catalog'), reason: 'Catalog access is not permitted for this group.' };
    }
    if (table === 'make_costing_requests' || COSTING_CHILD_TABLES.has(table)) {
      return { allowed: canReadRequests, reason: 'Costing request access is not permitted for this group.' };
    }
    return { allowed: canReadMake, reason: 'MAKE access is not permitted for this group.' };
  }

  if (table === 'make_products') return { allowed: canManageCatalog, reason: 'Catalog changes require catalog management permission.' };
  if (GLOBAL_ATTRIBUTE_TABLES.has(table)) return { allowed: canManageAttributes || canManageCatalog, reason: 'Global product attributes require designer or admin permission.' };
  if (table === 'make_costing_requests') {
    if (operation === 'insert') return { allowed: canCreateRequest, reason: 'Costing request creation is not permitted.' };
    if (operation === 'delete') return { allowed: canDeleteRequest, reason: 'Deleting a costing request requires designer or admin permission.' };
    return { allowed: canCreateRequest || canPriceRequest, reason: 'Costing request changes are not permitted.' };
  }
  if (COSTING_CHILD_TABLES.has(table)) {
    if (operation === 'insert') return { allowed: canCreateRequest, reason: 'Costing request creation is not permitted.' };
    if (operation === 'delete') return { allowed: canDeleteRequest, reason: 'Deleting costing items requires designer or admin permission.' };
    return { allowed: canPriceRequest, reason: 'Only an authorized furniture designer can price a costing request.' };
  }
  if (table === 'make_orders') {
    if (operation === 'insert') return { allowed: canPlaceOrder, reason: 'Order placement is not permitted.' };
    if (operation === 'delete') return { allowed: false, reason: 'Direct order deletion is disabled on the cloud gateway; use the authoritative TrueNAS atomic RPC.' };
    if (operation === 'upsert') return { allowed: false, reason: 'Manufacturing orders must be created or updated through their explicit workflow.' };
    const fields = payloadFields(payload);
    if (fields.some(field => ['money_received', 'amount_due', 'payment_status', 'final_price', 'total_price', 'production_hold', 'hold_reason'].includes(field))) {
      return { allowed: false, reason: 'Order financial summary fields cannot be modified directly through the cloud gateway; use the authoritative TrueNAS atomic RPC.' };
    }
    if (fields.some(field => ['current_stage', 'current_stage_photo', 'factory_manager_id', 'factory_manager_name'].includes(field))) {
      return { allowed: canAdvanceStage, reason: 'Only production staff can change production stages.' };
    }
    const transition = orderApprovalTransitionAllowed(actor, payload);
    if (!transition.allowed) return transition;
    if (fields.some(field => ['admin_approval_decision_by', 'admin_approval_decision_at'].includes(field)) && !admin) {
      return { allowed: false, reason: 'Only an administrator can decide a production release request.' };
    }
    const productionRequestFields = ['admin_approval_requested_by', 'admin_approval_requested_at', 'admin_approval_notes'];
    const hasProductionRequest = fields.some(field => productionRequestFields.includes(field)) ||
      payloadRows(payload).some(row => row.admin_approval_status === 'pending');
    if (hasProductionRequest && !(admin || actorHas(actor, 'request_make_production_approval'))) {
      return { allowed: false, reason: 'Requesting production release with an outstanding balance requires permission.' };
    }
    const hasProductionDecision = payloadRows(payload).some(row =>
      typeof row.admin_approval_status === 'string' && ['approved', 'rejected'].includes(row.admin_approval_status)
    );
    if (hasProductionDecision && !admin) {
      return { allowed: false, reason: 'Only an administrator can decide a production release request.' };
    }
    if (fields.includes('admin_approval_status') && !hasProductionRequest && !hasProductionDecision && !admin) {
      return { allowed: false, reason: 'Only an administrator can change the production release decision state.' };
    }
    return {
      allowed: admin || designer && (canPriceRequest || actorHas(actor, 'set_make_cost_price') || actorHas(actor, 'set_make_sale_price') || actorHas(actor, 'alter_make')) || canPlaceOrder || canAdvanceStage || canRecordPayment || canApproveOrder ||
        actorHas(actor, 'request_make_production_approval') || actorHas(actor, 'delete_make_order') || actorHas(actor, 'make_delete'),
      reason: 'Order changes are not permitted.',
    };
  }
  if (table === 'make_order_payments') {
    return { allowed: false, reason: 'Direct payment ledger mutations are disabled on the cloud gateway; use the authoritative TrueNAS atomic payment RPC.' };
  }
  if (table === 'make_order_updates') {
    if (operation === 'insert') {
      return authorizeGatewayTimelineWrite(actor, payload);
    }
    return { allowed: admin, reason: 'Only an administrator can alter or delete a production history entry.' };
  }
  if (table === 'make_order_approvals') {
    if (operation === 'delete') return { allowed: admin, reason: 'Only an administrator can delete an approval record.' };
    if (operation === 'update') return { allowed: false, reason: 'Approval audit entries are immutable.' };
    return { allowed: admin || canApproveOrder, reason: 'Order approval permission is required.' };
  }
  if (table === 'make_order_versions' || table === 'make_order_alteration_log') {
    if (operation === 'delete' || operation === 'update') return { allowed: admin, reason: 'Only an administrator can alter or remove an audit history entry.' };
    return {
      allowed: admin || designer || actorHas(actor, 'alter_make') || table === 'make_order_versions' && canApproveOrder,
      reason: table === 'make_order_versions' && canApproveOrder
        ? 'Order approval permission is required to create an approval snapshot.'
        : 'Order alteration permission is required.',
    };
  }
  if (table === 'make_order_items') {
    if (operation === 'insert') return { allowed: admin || designer || salesman && canPlaceOrder, reason: 'Adding order items is not permitted.' };
    if (operation === 'delete') return { allowed: admin || designer && (actorHas(actor, 'alter_make') || canPriceRequest), reason: 'Removing order items requires designer or administrator permission.' };
    const fields = payloadFields(payload);
    const salesSafeFields = new Set(['quantity', 'salesperson_note', 'updated_at']);
    if (salesman && !admin && fields.some(field => !salesSafeFields.has(field))) {
      return { allowed: false, reason: 'Sales staff may only update quantity and their item note.' };
    }
    return { allowed: admin || designer && (canPriceRequest || actorHas(actor, 'alter_make')) || salesman && canPlaceOrder, reason: 'Order item changes are not permitted.' };
  }
  if (table === 'make_order_parts') {
    return { allowed: admin || designer && actorHas(actor, 'alter_make'), reason: 'Order part changes require designer alteration permission.' };
  }
  if (ORDER_CHILD_TABLES.has(table)) return { allowed: false, reason: 'This order operation is not permitted.' };
  return { allowed: false, reason: 'This operation is not permitted.' };
}

function erase(row: Record<string, unknown>, fields: string[]): void {
  for (const field of fields) delete row[field];
}

const SENSITIVE_COST_FIELDS = ['cost_price', 'item_cost_price'];
const SENSITIVE_SALE_FIELDS = ['sale_price', 'item_sale_price', 'custom_price', 'discount_type', 'discount_value', 'discount_amount', 'final_price', 'final_item_price', 'total_price', 'max_discount_type', 'max_discount_value'];
const PRODUCTION_FILE_FIELDS = ['blueprint_url', 'factory_blueprint_url'];
const CUSTOMER_DRAWING_FIELDS = ['product_drawing_url', 'technical_drawing_url'];
const FACTORY_PHOTO_FIELDS = ['current_stage_photo', 'stage_photo_url', 'factory_photo_url', 'photo_url', 'photo_urls'];

function sanitizeObjectTree(source: unknown, actor: MakeGatewayActor): unknown {
  if (Array.isArray(source)) return source.map(item => sanitizeObjectTree(item, actor));
  if (!source || typeof source !== 'object') return source;
  const row = { ...(source as Record<string, unknown>) };
  erase(row, ['password_hash']);
  const looksLikeStaffProfile = ['auth_id', 'group_id', 'username', 'full_name'].some(field => field in row);
  if (looksLikeStaffProfile && !actorIsAdmin(actor)) {
    erase(row, ['auth_id']);
    const isOwnProfile = Number(row.id) === actor.id;
    if (!actorCanManageUsers(actor) && !isOwnProfile) {
      erase(row, ['email', 'phone', 'group_id', 'is_active']);
    }
  }
  if (!canViewCost(actor)) erase(row, SENSITIVE_COST_FIELDS);
  if (!canViewSale(actor)) erase(row, SENSITIVE_SALE_FIELDS);
  if (!canViewBlueprint(actor)) erase(row, PRODUCTION_FILE_FIELDS);
  if (!canViewProductDrawing(actor)) erase(row, CUSTOMER_DRAWING_FIELDS);
  if (!canViewFactoryPhotos(actor)) erase(row, FACTORY_PHOTO_FIELDS);
  if (actorIsFactory(actor) || !actorIsAdmin(actor) && !actorIsDesigner(actor) && !actorIsSalesman(actor) && !actorHas(actor, 'view_product_image')) erase(row, ['main_image']);
  for (const [key, value] of Object.entries(row)) row[key] = sanitizeObjectTree(value, actor);
  return row;
}

export function sanitizeGatewayRow(table: string, source: unknown, actor: MakeGatewayActor): unknown {
  // Relations returned by PostgREST are nested objects and may contain private
  // fields even when the root table is safe. Sanitize recursively by field name.
  return sanitizeObjectTree(source, actor);
}

export function safeProfileFieldsForGateway(): string {
  return 'id,username,full_name,role,email,phone,is_active,created_at,group_id,auth_id,user_groups(id,name,description,permissions,is_active)';
}

export interface FailoverLeaseRecord {
  id?: string;
  active_primary: 'truenas' | 'supabase' | string;
  cluster_status?: string | null;
  failover_epoch: number | string;
  lease_holder?: string | null;
  lease_expires_at?: string | null;
  max_duration_seconds?: number | null;
  fencing_token?: number | string;
  reason?: string | null;
  updated_at?: string | null;
}

export const MAX_FAILOVER_LEASE_DURATION_MS = 60 * 60 * 1000; // 60 minutes maximum

export function evaluateFailoverLease(
  lease: FailoverLeaseRecord | null | undefined,
  requestEpoch?: string | number | null,
  nowMs: number = Date.now()
): { allowed: boolean; code?: string; reason?: string } {
  if (!lease) {
    return {
      allowed: false,
      code: 'LEASE_CHECK_FAILED',
      reason: 'Authoritative cluster failover lease record is missing or inaccessible.'
    };
  }

  // 1. Require active_primary = 'supabase'
  if (lease.active_primary !== 'supabase') {
    return {
      allowed: false,
      code: 'GATEWAY_FENCED',
      reason: 'FENCED_WRITE_ERROR: TrueNAS is authoritative primary. Cloud gateway mutations are fenced to prevent split-brain.'
    };
  }

  // 2. Require cluster_status = 'FAILOVER_ACTIVE'
  const status = lease.cluster_status || 'NORMAL_PRIMARY';
  if (status !== 'FAILOVER_ACTIVE') {
    return {
      allowed: false,
      code: 'INVALID_CLUSTER_STATE',
      reason: `FENCED_WRITE_ERROR: Supabase cluster status is "${status}". Cloud failover writes strictly require status "FAILOVER_ACTIVE".`
    };
  }

  // 3. Require non-NULL, unexpired lease
  if (!lease.lease_expires_at) {
    return {
      allowed: false,
      code: 'LEASE_NULL_EXPIRY',
      reason: 'FENCED_WRITE_ERROR: Supabase failover lease has NULL expiry. Indefinite authorization is forbidden.'
    };
  }

  const expiresAt = new Date(lease.lease_expires_at).getTime();
  if (isNaN(expiresAt) || expiresAt < nowMs) {
    return {
      allowed: false,
      code: 'LEASE_EXPIRED',
      reason: `FENCED_WRITE_ERROR: Supabase failover lease expired at ${lease.lease_expires_at}. Cloud gateway mutations are fenced.`
    };
  }

  // 4. Enforce maximum failover lease duration (60 minutes)
  const maxDuration = lease.max_duration_seconds ? lease.max_duration_seconds * 1000 : MAX_FAILOVER_LEASE_DURATION_MS;
  if (expiresAt > nowMs + maxDuration + 5000) {
    return {
      allowed: false,
      code: 'LEASE_DURATION_EXCEEDED',
      reason: `FENCED_WRITE_ERROR: Supabase failover lease duration exceeds maximum allowed limit (${maxDuration / 1000} seconds).`
    };
  }

  // 5. Require valid, mandatory client epoch
  if (requestEpoch === undefined || requestEpoch === null || requestEpoch === '') {
    return {
      allowed: false,
      code: 'MISSING_EPOCH',
      reason: 'FENCED_WRITE_ERROR: Mandatory client failover epoch was not provided.'
    };
  }

  const clientEpoch = Number(requestEpoch);
  if (!Number.isInteger(clientEpoch) || clientEpoch <= 0) {
    return {
      allowed: false,
      code: 'INVALID_EPOCH',
      reason: `FENCED_WRITE_ERROR: Malformed client failover epoch "${requestEpoch}". Positive integer required.`
    };
  }

  // 6. Reject stale epochs
  if (clientEpoch !== Number(lease.failover_epoch)) {
    return {
      allowed: false,
      code: 'STALE_EPOCH',
      reason: `FENCED_WRITE_ERROR: Stale failover epoch: client supplied ${requestEpoch}, active cluster epoch is ${lease.failover_epoch}.`
    };
  }

  return { allowed: true };
}


