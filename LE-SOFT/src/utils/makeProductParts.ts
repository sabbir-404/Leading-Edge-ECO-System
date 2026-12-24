/**
 * Authoritative MAKE Product Parts, Departmental Costing & Worksheet Engine (Rev 2)
 * Shared by LE-SOFT Desktop Renderer, Electron Main Process, and Tests.
 *
 * Implements make_product_parts_phase1_plan.md (Rev 2):
 *  - Component Cost Per Finished Product = Quantity Per Product × Individual Component Unit Cost
 *  - Required Component Quantity = Ordered Product Quantity × Quantity Per Product
 *  - Total Component Cost For Order = Required Component Quantity × Individual Component Unit Cost
 *  - Total Manufacturing Cost Per Finished Product = Sum of All Enabled Component Costs Per Finished Product
 *  - Existing Product Costing Preservation (Rules 1-8)
 *  - Locked Decisions D1-D4
 */

export type PartDepartment = 'metal' | 'wooden' | 'fabric';
export type PartProductionStatus = 'pending' | 'in_production' | 'completed';
export type CostApprovalStatus = 'approved' | 'pending_approval' | 'rejected';
export type ProductCostingState =
  | 'parts'
  | 'manual_populated'
  | 'manual_confirmed_zero'
  | 'manual_legacy_zero'
  | 'manual_empty';

export interface ProductPartInput {
  id?: number | null;
  product_id?: number | null;
  department: PartDepartment;
  is_enabled: boolean;
  part_name?: string | null;
  material_spec?: string | null;
  dimensions?: string | null;
  color_finish?: string | null;
  quality_grade?: string | null;
  quantity_per_product?: number | string | null;
  unit_cost_price?: number | string | null;
  /** @deprecated Legacy alias read only as fallback when unit_cost_price is omitted */
  cost_price?: number | string | null;
  cost_per_product?: number | null;
  zero_cost_confirmed?: boolean;
  pending_unit_cost_price?: number | null;
  pending_zero_cost_confirmed?: boolean;
  cost_approval_status?: CostApprovalStatus;
  cost_proposed_by?: string | null;
  cost_proposed_at?: string | null;
  cost_approved_by?: string | null;
  cost_approved_at?: string | null;
  cost_approval_notes?: string | null;
  drawing_url?: string | null;
  attachment_urls?: string[];
  manufacturing_notes?: string | null;
}

export interface NormalizedProductPart extends ProductPartInput {
  quantity_per_product: number;
  unit_cost_price: number | null;
  cost_per_product: number;
  zero_cost_confirmed: boolean;
  attachment_urls: string[];
}

export interface CalculatedPartsCostResult {
  valid: boolean;
  error?: string;
  costing_mode: 'parts' | 'manual';
  metal_cost: number;
  wooden_cost: number;
  fabric_cost: number;
  total_cost: number | null;
  manual_cost_price: number | null;
  manual_zero_cost_confirmed: boolean;
  contributing_departments: PartDepartment[];
  parts: NormalizedProductPart[];
}

export interface PartsActorContext {
  roleSlug:
    | 'admin'
    | 'main_factory_manager'
    | 'metal_factory_manager'
    | 'wooden_factory_manager'
    | 'fabric_factory_manager'
    | 'designer'
    | 'auditor'
    | 'salesman';
  roleLabel: string;
  department: PartDepartment | null;
  isAdmin: boolean;
  isDesigner: boolean;
  isMainFactoryManager: boolean;
  isDepartmentalManager: boolean;
  isAnyFactoryManager: boolean;
  isSalesman: boolean;
  allowedDepartments: PartDepartment[];
  editableDepartments: PartDepartment[];
  editableSpecDepartments: PartDepartment[];
  editableCostDepartments: PartDepartment[];
  canViewProductParts: boolean;
  canViewCombinedCost: boolean;
  canViewCostPrice: boolean;
  canEditPartSpecs: boolean;
  canEditPartCost: boolean;
  canApprovePartCost: boolean;
  canGenerateDeptWorksheet: boolean;
  canGenerateConsolidatedWorksheet: boolean;
  canUpdatePartStatus: boolean;
}

export const PART_DEPARTMENTS: readonly PartDepartment[] = ['metal', 'wooden', 'fabric'] as const;

export function roundMoney(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function formatPartsBDT(amount: number | string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  return `৳${roundMoney(num).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function departmentLabel(dept: PartDepartment): string {
  if (dept === 'metal') return 'Metal Part';
  if (dept === 'wooden') return 'Wooden Part';
  return 'Fabric Part';
}

export function calculateOrderPartMetrics(
  orderedProductQty: number,
  quantityPerProduct: number,
  unitCostPrice: number,
) {
  const ordered = roundMoney(orderedProductQty);
  const qtyPerProd = roundMoney(quantityPerProduct);
  const unitCost = roundMoney(unitCostPrice);
  const required_quantity = roundMoney(ordered * qtyPerProd);
  const cost_per_product = roundMoney(qtyPerProd * unitCost);
  const total_cost_price = roundMoney(required_quantity * unitCost);
  return { required_quantity, cost_per_product, total_cost_price };
}

export function resolveProductCostingState(
  product: {
    costing_mode?: string | null;
    cost_price?: number | string | null;
    manual_cost_price?: number | string | null;
    manual_zero_cost_confirmed?: boolean | null;
  },
  enabledPartsCount = 0,
): ProductCostingState {
  if (enabledPartsCount > 0 || product.costing_mode === 'parts') return 'parts';
  const hasManual =
    product.manual_cost_price !== undefined &&
    product.manual_cost_price !== null &&
    String(product.manual_cost_price).trim() !== '';
  if (hasManual) {
    const mv = roundMoney(Number(product.manual_cost_price));
    if (mv > 0) return 'manual_populated';
    if (mv === 0 && Boolean(product.manual_zero_cost_confirmed)) return 'manual_confirmed_zero';
  }
  const hasLegacy =
    product.cost_price !== undefined &&
    product.cost_price !== null &&
    String(product.cost_price).trim() !== '';
  if (hasLegacy) {
    const lv = roundMoney(Number(product.cost_price));
    if (lv > 0) return 'manual_populated';
    if (lv === 0) return 'manual_legacy_zero';
  }
  return 'manual_empty';
}

export function resolveDesktopPartsActor(user: Record<string, any> | null | undefined): PartsActorContext {
  const u = user || {};
  const role = String(u.role || '').toLowerCase().trim();
  const groupName = String(u.user_group_name || u.user_groups?.name || '').toLowerCase().trim();
  const perms: Record<string, any> = typeof u.permissions === 'object' && u.permissions ? u.permissions : {};
  const permDept = String(perms.make_department || '').toLowerCase().trim();

  const isAdmin =
    role === 'superadmin' ||
    role === 'admin' ||
    groupName.includes('super admin') ||
    groupName.includes('admin');

  const isAuditor =
    !isAdmin &&
    (role === 'auditor' || role === 'make_auditor' || role === 'portal_auditor' || groupName.includes('auditor'));

  const isMetal =
    !isAdmin &&
    !isAuditor &&
    (role === 'metal_factory_manager' ||
      permDept === 'metal' ||
      groupName.includes('metal factory') ||
      groupName.includes('metal manager'));

  const isWooden =
    !isAdmin &&
    !isAuditor &&
    !isMetal &&
    (role === 'wooden_factory_manager' ||
      permDept === 'wooden' ||
      permDept === 'wood' ||
      groupName.includes('wooden factory') ||
      groupName.includes('wood factory') ||
      groupName.includes('wooden manager'));

  const isFabric =
    !isAdmin &&
    !isAuditor &&
    !isMetal &&
    !isWooden &&
    (role === 'fabric_factory_manager' ||
      permDept === 'fabric' ||
      groupName.includes('fabric factory') ||
      groupName.includes('fabric manager'));

  const isDepartmentalManager = isMetal || isWooden || isFabric;
  const department: PartDepartment | null = isMetal ? 'metal' : isWooden ? 'wooden' : isFabric ? 'fabric' : null;

  const isDesigner =
    !isAdmin &&
    !isAuditor &&
    !isDepartmentalManager &&
    (role === 'designer' ||
      role === 'furniture_designer' ||
      role === 'make_designer' ||
      groupName.includes('designer') ||
      Boolean(perms.set_make_cost_price && perms.set_make_sale_price));

  const isMainFactoryManager =
    !isAdmin &&
    !isAuditor &&
    !isDepartmentalManager &&
    !isDesigner &&
    (role === 'factory_manager' ||
      role === 'factory manager' ||
      role === 'make_factory_manager' ||
      role === 'factory' ||
      groupName.includes('factory'));

  const isAnyFactoryManager = isMainFactoryManager || isDepartmentalManager;
  const isSalesman = !isAdmin && !isAuditor && !isDesigner && !isAnyFactoryManager;

  // D1: Salesman gets zero access to Product Parts and zero internal cost visibility
  const allowedDepartments: PartDepartment[] =
    isAdmin || isMainFactoryManager || isDesigner
      ? ['metal', 'wooden', 'fabric']
      : isDepartmentalManager && department
      ? [department]
      : [];

  // D3: Separate catalog spec vs cost editing permissions; departmental managers default read-only
  let editableSpecDepartments: PartDepartment[] = [];
  let editableCostDepartments: PartDepartment[] = [];

  if (isAdmin || isDesigner) {
    editableSpecDepartments = ['metal', 'wooden', 'fabric'];
    editableCostDepartments = ['metal', 'wooden', 'fabric'];
  } else if (isMainFactoryManager) {
    if (perms.edit_make_product_parts || perms.write_make_catalog) {
      editableSpecDepartments = ['metal', 'wooden', 'fabric'];
    }
    if (perms.edit_make_product_parts_cost) {
      editableCostDepartments = ['metal', 'wooden', 'fabric'];
    }
  } else if (isDepartmentalManager && department) {
    if (perms.edit_own_part_specs) {
      editableSpecDepartments = [department];
    }
    if (perms.edit_own_part_cost) {
      editableCostDepartments = [department];
    }
  }

  const editableDepartments = Array.from(new Set([...editableSpecDepartments, ...editableCostDepartments]));

  // D2: Only Admin & Furniture Designer approve component costs
  const canApprovePartCost = isAdmin || isDesigner;
  const canViewCombinedCost = isAdmin || isMainFactoryManager || isDesigner;

  const roleSlug: PartsActorContext['roleSlug'] = isAdmin
    ? 'admin'
    : isMainFactoryManager
    ? 'main_factory_manager'
    : isMetal
    ? 'metal_factory_manager'
    : isWooden
    ? 'wooden_factory_manager'
    : isFabric
    ? 'fabric_factory_manager'
    : isDesigner
    ? 'designer'
    : isAuditor
    ? 'auditor'
    : 'salesman';

  const roleLabelMap: Record<PartsActorContext['roleSlug'], string> = {
    admin: 'Administrator',
    main_factory_manager: 'Factory Manager',
    metal_factory_manager: 'Metal Factory Manager',
    wooden_factory_manager: 'Wooden Factory Manager',
    fabric_factory_manager: 'Fabric Factory Manager',
    designer: 'Furniture Designer',
    auditor: 'Auditor / Management',
    salesman: 'Salesman',
  };

  return {
    roleSlug,
    roleLabel: roleLabelMap[roleSlug],
    department,
    isAdmin,
    isDesigner,
    isMainFactoryManager,
    isDepartmentalManager,
    isAnyFactoryManager,
    isSalesman,
    allowedDepartments,
    editableDepartments,
    editableSpecDepartments,
    editableCostDepartments,
    canViewProductParts: allowedDepartments.length > 0,
    canViewCombinedCost,
    canViewCostPrice: canViewCombinedCost,
    canEditPartSpecs: editableSpecDepartments.length > 0,
    canEditPartCost: editableCostDepartments.length > 0,
    canApprovePartCost,
    canGenerateDeptWorksheet: isAdmin || isMainFactoryManager || isDepartmentalManager,
    canGenerateConsolidatedWorksheet: isAdmin || isMainFactoryManager,
    canUpdatePartStatus: isAdmin || isMainFactoryManager || isDepartmentalManager,
  };
}

export function calculateProductPartsCost(
  partsInput: ProductPartInput[],
  manualCost?: number | string | null,
  manualZeroConfirmed = false,
): CalculatedPartsCostResult {
  const byDept = new Map<PartDepartment, ProductPartInput>();
  for (const p of partsInput || []) {
    if (!p || !PART_DEPARTMENTS.includes(p.department)) {
      return {
        valid: false,
        error: `Invalid manufacturing component department: ${String(p?.department || '')}`,
        costing_mode: 'manual',
        metal_cost: 0,
        wooden_cost: 0,
        fabric_cost: 0,
        total_cost: null,
        manual_cost_price: null,
        manual_zero_cost_confirmed: false,
        contributing_departments: [],
        parts: [],
      };
    }
    byDept.set(p.department, p);
  }

  let metalCost = 0;
  let woodenCost = 0;
  let fabricCost = 0;
  const contributing: PartDepartment[] = [];
  const normalized: NormalizedProductPart[] = [];

  for (const dept of PART_DEPARTMENTS) {
    const raw = byDept.get(dept) || { department: dept, is_enabled: false };
    const isEnabled = Boolean(raw.is_enabled);
    const zeroConfirmed = Boolean(raw.zero_cost_confirmed);

    const rawQty =
      raw.quantity_per_product === undefined || raw.quantity_per_product === null || raw.quantity_per_product === ''
        ? 1
        : Number(raw.quantity_per_product);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      return {
        valid: false,
        error: `${departmentLabel(dept)} quantity per product must be greater than zero.`,
        costing_mode: 'manual',
        metal_cost: 0,
        wooden_cost: 0,
        fabric_cost: 0,
        total_cost: null,
        manual_cost_price: null,
        manual_zero_cost_confirmed: false,
        contributing_departments: [],
        parts: [],
      };
    }
    const qtyPerProd = roundMoney(rawQty);

    const rawCostVal = raw.unit_cost_price !== undefined ? raw.unit_cost_price : raw.cost_price;
    const hasCost = rawCostVal !== undefined && rawCostVal !== null && String(rawCostVal).trim() !== '';
    let unitCostVal: number | null = null;
    if (hasCost) {
      const parsed = Number(rawCostVal);
      if (!Number.isFinite(parsed)) {
        return {
          valid: false,
          error: `${departmentLabel(dept)} individual unit cost must be a valid number.`,
          costing_mode: 'manual',
          metal_cost: 0,
          wooden_cost: 0,
          fabric_cost: 0,
          total_cost: null,
          manual_cost_price: null,
          manual_zero_cost_confirmed: false,
          contributing_departments: [],
          parts: [],
        };
      }
      unitCostVal = roundMoney(parsed);
      if (unitCostVal < 0) {
        return {
          valid: false,
          error: `${departmentLabel(dept)} individual unit cost cannot be negative.`,
          costing_mode: 'manual',
          metal_cost: 0,
          wooden_cost: 0,
          fabric_cost: 0,
          total_cost: null,
          manual_cost_price: null,
          manual_zero_cost_confirmed: false,
          contributing_departments: [],
          parts: [],
        };
      }
    }

    const partName = String(raw.part_name || '').trim();
    const materialSpec = String(raw.material_spec || '').trim();

    if (isEnabled) {
      if (!partName && !materialSpec) {
        return {
          valid: false,
          error: `${departmentLabel(dept)} requires a Part Name or Material specification when enabled.`,
          costing_mode: 'parts',
          metal_cost: 0,
          wooden_cost: 0,
          fabric_cost: 0,
          total_cost: null,
          manual_cost_price: null,
          manual_zero_cost_confirmed: false,
          contributing_departments: [],
          parts: [],
        };
      }
      if (unitCostVal === null) {
        if (zeroConfirmed) {
          unitCostVal = 0;
        } else {
          return {
            valid: false,
            error: `${departmentLabel(dept)} individual unit cost is required when enabled unless zero-cost is explicitly confirmed.`,
            costing_mode: 'parts',
            metal_cost: 0,
            wooden_cost: 0,
            fabric_cost: 0,
            total_cost: null,
            manual_cost_price: null,
            manual_zero_cost_confirmed: false,
            contributing_departments: [],
            parts: [],
          };
        }
      } else if (unitCostVal === 0 && !zeroConfirmed) {
        return {
          valid: false,
          error: `${departmentLabel(dept)} has ৳0.00 unit cost. Please confirm intentional zero cost explicitly.`,
          costing_mode: 'parts',
          metal_cost: 0,
          wooden_cost: 0,
          fabric_cost: 0,
          total_cost: null,
          manual_cost_price: null,
          manual_zero_cost_confirmed: false,
          contributing_departments: [],
          parts: [],
        };
      }
    }

    const costPerProduct = isEnabled ? roundMoney(qtyPerProd * (unitCostVal ?? 0)) : 0;
    if (isEnabled) {
      contributing.push(dept);
      if (dept === 'metal') metalCost = costPerProduct;
      if (dept === 'wooden') woodenCost = costPerProduct;
      if (dept === 'fabric') fabricCost = costPerProduct;
    }

    normalized.push({
      ...raw,
      department: dept,
      is_enabled: isEnabled,
      part_name: partName,
      material_spec: materialSpec,
      zero_cost_confirmed: zeroConfirmed,
      quantity_per_product: qtyPerProd,
      unit_cost_price: unitCostVal,
      cost_per_product: costPerProduct,
      attachment_urls: Array.isArray(raw.attachment_urls) ? raw.attachment_urls : [],
    });
  }

  // Validate preserved manual cost (Rules 2, 4, 5)
  const hasManual = manualCost !== undefined && manualCost !== null && String(manualCost).trim() !== '';
  let manualVal: number | null = null;
  if (hasManual) {
    const manualNum = Number(manualCost);
    if (!Number.isFinite(manualNum) || manualNum < 0) {
      return {
        valid: false,
        error: 'Direct manufacturing cost cannot be negative.',
        costing_mode: 'manual',
        metal_cost: 0,
        wooden_cost: 0,
        fabric_cost: 0,
        total_cost: null,
        manual_cost_price: null,
        manual_zero_cost_confirmed: false,
        contributing_departments: [],
        parts: normalized,
      };
    }
    manualVal = roundMoney(manualNum);
    if (manualVal === 0 && !manualZeroConfirmed) {
      return {
        valid: false,
        error: 'Intentional zero direct manufacturing cost (৳0.00) requires explicit confirmation.',
        costing_mode: 'manual',
        metal_cost: 0,
        wooden_cost: 0,
        fabric_cost: 0,
        total_cost: null,
        manual_cost_price: null,
        manual_zero_cost_confirmed: false,
        contributing_departments: [],
        parts: normalized,
      };
    }
  }

  if (contributing.length > 0) {
    return {
      valid: true,
      costing_mode: 'parts',
      metal_cost: roundMoney(metalCost),
      wooden_cost: roundMoney(woodenCost),
      fabric_cost: roundMoney(fabricCost),
      total_cost: roundMoney(metalCost + woodenCost + fabricCost),
      manual_cost_price: manualVal,
      manual_zero_cost_confirmed: manualVal === 0 && Boolean(manualZeroConfirmed),
      contributing_departments: contributing,
      parts: normalized,
    };
  }

  // Manual mode: NULL remains NULL (never coerced to 0.00)
  return {
    valid: true,
    costing_mode: 'manual',
    metal_cost: 0,
    wooden_cost: 0,
    fabric_cost: 0,
    total_cost: manualVal,
    manual_cost_price: manualVal,
    manual_zero_cost_confirmed: manualVal === 0 && Boolean(manualZeroConfirmed),
    contributing_departments: [],
    parts: normalized,
  };
}

export function renderDesktopWorksheetHtml(params: {
  title: string;
  departmentLabel: string;
  mode: PartDepartment | 'consolidated';
  generatedBy: string;
  canViewCombinedCost: boolean;
  rows: Array<Record<string, any>>;
}): string {
  const esc = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const deptTotals = { metal: 0, wooden: 0, fabric: 0 };
  let totalReq = 0;
  const orderNums = new Set<string>();

  for (const r of params.rows) {
    const d = r.department as PartDepartment;
    if (d in deptTotals) deptTotals[d] = roundMoney(deptTotals[d] + Number(r.total_cost_price || 0));
    totalReq = roundMoney(totalReq + Number(r.required_quantity || 0));
    if (r.order_number) orderNums.add(String(r.order_number));
  }

  const combined = roundMoney(deptTotals.metal + deptTotals.wooden + deptTotals.fabric);
  const summaryHtml =
    params.mode === 'consolidated' && params.canViewCombinedCost
      ? `<div class="grid">
          <div class="box"><span>Metal Cost</span><strong>${esc(formatPartsBDT(deptTotals.metal))}</strong></div>
          <div class="box"><span>Wooden Cost</span><strong>${esc(formatPartsBDT(deptTotals.wooden))}</strong></div>
          <div class="box"><span>Fabric Cost</span><strong>${esc(formatPartsBDT(deptTotals.fabric))}</strong></div>
          <div class="box accent"><span>Combined Manufacturing Cost</span><strong>${esc(formatPartsBDT(combined))}</strong></div>
        </div>`
      : `<div class="grid">
          <div class="box"><span>Orders</span><strong>${orderNums.size}</strong></div>
          <div class="box"><span>Part Lines</span><strong>${params.rows.length}</strong></div>
          <div class="box"><span>Required Units</span><strong>${totalReq}</strong></div>
          <div class="box accent"><span>${esc(params.departmentLabel)} Cost</span><strong>${esc(formatPartsBDT(params.mode !== 'consolidated' ? deptTotals[params.mode] : 0))}</strong></div>
        </div>`;

  const bodyRows = params.rows
    .map((r) => {
      const unitCost = Number(r.unit_cost_price ?? 0);
      const cpp = r.cost_per_product != null ? Number(r.cost_per_product) : roundMoney(Number(r.quantity_per_product || 1) * unitCost);
      return `<tr>
        <td><strong>${esc(r.order_number)}</strong><br><small>${esc(r.customer_name)}</small></td>
        <td><strong>${esc(r.product_name)}</strong><br><small>${esc(r.product_dimensions || '')} ${esc(r.product_color || '')}</small></td>
        <td>${esc(departmentLabel(r.department))}</td>
        <td><strong>${esc(r.part_name)}</strong><br><small>${esc([r.material_spec, r.part_dimensions, r.color_finish, r.quality_grade].filter(Boolean).join(' · '))}</small>${r.manufacturing_notes ? `<br><small>Notes: ${esc(r.manufacturing_notes)}</small>` : ''}</td>
        <td style="text-align:center;">${esc(r.ordered_quantity)} × ${esc(r.quantity_per_product)} = <strong>${esc(r.required_quantity)}</strong></td>
        <td style="text-align:right;"><small>${esc(formatPartsBDT(unitCost))}/unit · ${esc(formatPartsBDT(cpp))}/prod</small><br><strong>${esc(formatPartsBDT(r.total_cost_price))}</strong></td>
        <td>${esc(String(r.production_status || 'pending').replace(/_/g, ' '))}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(params.title)}</title>
  <style>
    @page{size:A4 landscape;margin:14mm;}
    body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;color:#141517;padding:20px;font-size:12px;}
    .head{display:flex;justify-content:space-between;border-bottom:2px solid #ea580c;padding-bottom:10px;margin-bottom:14px;}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px;}
    .box{border:1px solid #cbd5e1;border-radius:8px;padding:10px;background:#f8fafc;}
    .box span{display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:#64748b;}
    .box strong{font-size:15px;font-weight:800;}
    .box.accent{background:#fef1e8;border-color:#fdba74;}
    .box.accent strong{color:#c2410c;}
    table{width:100%;border-collapse:collapse;}
    th,td{border:1px solid #cbd5e1;padding:8px;vertical-align:top;text-align:left;}
    th{background:#f1f5f9;font-size:10.5px;text-transform:uppercase;}
    @media print{.no-print{display:none!important;}body{padding:0;}}
  </style></head><body>
    <div class="no-print" style="text-align:right;margin-bottom:10px;"><button onclick="window.print()" style="background:#ea580c;color:#fff;border:none;padding:8px 16px;border-radius:8px;font-weight:700;cursor:pointer;">Print / Save PDF</button></div>
    <div class="head">
      <div><strong style="font-size:17px;">LEADING <span style="color:#ea580c;">EDGE</span>®</strong><h2 style="margin:4px 0 0;">${esc(params.title)}</h2><div>Scope: <strong>${esc(params.departmentLabel)}</strong></div></div>
      <div style="text-align:right;font-size:11px;">Generated: ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC<br>Prepared for: ${esc(params.generatedBy)}</div>
    </div>
    ${summaryHtml}
    <table><thead><tr><th>Order / Customer</th><th>Product</th><th>Dept</th><th>Component Specs</th><th>Required Qty</th><th>Dept Cost</th><th>Status</th></tr></thead><tbody>${bodyRows}</tbody></table>
  </body></html>`;
}
