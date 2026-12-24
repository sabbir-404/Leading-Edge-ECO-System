import { describe, it, expect, beforeEach } from 'vitest';
import {
  calculateOrderPartMetrics,
  calculateProductPartsCost,
  renderDesktopWorksheetHtml,
  resolveDesktopPartsActor,
  resolveProductCostingState,
} from './makeProductParts';
import {
  canApprovePartCost,
  canEditOwnPartCost,
  canEditOwnPartSpecs,
  canViewCombinedManufacturingCost,
  canViewCostPrice,
  canViewProductParts,
  isMainFactoryManager,
  isSalesperson,
} from './permissions';

describe('LE-SOFT MAKE Product Parts & Departmental Costing (Rev 2)', () => {
  beforeEach(() => {
    const store: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => {
        store[k] = String(v);
      },
      removeItem: (k: string) => {
        delete store[k];
      },
      clear: () => {
        for (const k of Object.keys(store)) delete store[k];
      },
    };
  });

  it('computes the exact Rev 2 worked example (Metal 2x500 + Fabric 1x300 = 1300; order qty 5 => 6500)', () => {
    const calc = calculateProductPartsCost([
      { department: 'metal', is_enabled: true, part_name: 'Frame', quantity_per_product: 2, unit_cost_price: 500 },
      { department: 'wooden', is_enabled: false, part_name: 'None', quantity_per_product: 1, unit_cost_price: 200 },
      { department: 'fabric', is_enabled: true, part_name: 'Seat', quantity_per_product: 1, unit_cost_price: 300 },
    ], 999);

    expect(calc.valid).toBe(true);
    expect(calc.costing_mode).toBe('parts');
    expect(calc.metal_cost).toBe(1000);
    expect(calc.wooden_cost).toBe(0);
    expect(calc.fabric_cost).toBe(300);
    expect(calc.total_cost).toBe(1300);
    // Rule 5: previous manual cost preserved separately
    expect(calc.manual_cost_price).toBe(999);

    const metalOrder = calculateOrderPartMetrics(5, 2, 500);
    const fabricOrder = calculateOrderPartMetrics(5, 1, 300);
    expect(metalOrder).toEqual({ required_quantity: 10, cost_per_product: 1000, total_cost_price: 5000 });
    expect(fabricOrder).toEqual({ required_quantity: 5, cost_per_product: 300, total_cost_price: 1500 });
    expect(metalOrder.total_cost_price + fabricOrder.total_cost_price).toBe(6500);
  });

  it('handles decimal quantities and unit costs with exact 2-decimal rounding across all 8 combinations', () => {
    const dec = calculateProductPartsCost([
      { department: 'metal', is_enabled: true, part_name: 'Legs', quantity_per_product: 1.5, unit_cost_price: 333.33 },
      { department: 'wooden', is_enabled: true, part_name: 'Oak', quantity_per_product: 2, unit_cost_price: 749.55 },
      { department: 'fabric', is_enabled: true, part_name: 'Cover', quantity_per_product: 1, unit_cost_price: 250.90 },
    ]);
    expect(dec.valid).toBe(true);
    expect(dec.metal_cost).toBe(500);
    expect(dec.wooden_cost).toBe(1499.1);
    expect(dec.fabric_cost).toBe(250.9);
    expect(dec.total_cost).toBe(2250);

    // Order of 4 units
    expect(calculateOrderPartMetrics(4, 1.5, 333.33)).toEqual({
      required_quantity: 6,
      cost_per_product: 500,
      total_cost_price: 1999.98,
    });

    // All 8 enabled combinations
    const combos: Array<[boolean, boolean, boolean, number | null, 'parts' | 'manual']> = [
      [false, false, false, 1800, 'manual'],
      [true, false, false, 1000, 'parts'],
      [false, true, false, 600, 'parts'],
      [false, false, true, 300, 'parts'],
      [true, true, false, 1600, 'parts'],
      [true, false, true, 1300, 'parts'],
      [false, true, true, 900, 'parts'],
      [true, true, true, 1900, 'parts'],
    ];
    for (const [m, w, f, expected, mode] of combos) {
      const res = calculateProductPartsCost(
        [
          { department: 'metal', is_enabled: m, part_name: 'M', quantity_per_product: 2, unit_cost_price: 500 },
          { department: 'wooden', is_enabled: w, part_name: 'W', quantity_per_product: 1, unit_cost_price: 600 },
          { department: 'fabric', is_enabled: f, part_name: 'F', quantity_per_product: 1, unit_cost_price: 300 },
        ],
        1800,
      );
      expect(res.valid).toBe(true);
      expect(res.costing_mode).toBe(mode);
      expect(res.total_cost).toBe(expected);
    }
  });

  it('enforces Existing Product Costing Preservation rules (NULL, legacy 0.00, confirmed 0.00, required spec)', () => {
    // Missing manual cost stays NULL (never coerced to 0.00)
    const emptyManual = calculateProductPartsCost([], null);
    expect(emptyManual.valid).toBe(true);
    expect(emptyManual.costing_mode).toBe('manual');
    expect(emptyManual.total_cost).toBeNull();
    expect(emptyManual.manual_cost_price).toBeNull();

    // Unconfirmed zero manual cost rejected; confirmed zero accepted
    expect(calculateProductPartsCost([], 0, false).valid).toBe(false);
    const confirmedManualZero = calculateProductPartsCost([], 0, true);
    expect(confirmedManualZero.valid).toBe(true);
    expect(confirmedManualZero.total_cost).toBe(0);
    expect(confirmedManualZero.manual_zero_cost_confirmed).toBe(true);

    // Unconfirmed zero enabled part rejected; confirmed zero accepted
    expect(
      calculateProductPartsCost([
        { department: 'metal', is_enabled: true, part_name: 'Bracket', quantity_per_product: 1, unit_cost_price: 0, zero_cost_confirmed: false },
      ]).valid,
    ).toBe(false);
    expect(
      calculateProductPartsCost([
        { department: 'metal', is_enabled: true, part_name: 'Bracket', quantity_per_product: 1, unit_cost_price: 0, zero_cost_confirmed: true },
      ]).valid,
    ).toBe(true);

    // Enabled part without part_name or material_spec rejected
    expect(
      calculateProductPartsCost([
        { department: 'metal', is_enabled: true, part_name: '', material_spec: '', quantity_per_product: 1, unit_cost_price: 500 },
      ]).valid,
    ).toBe(false);

    // Costing state classification distinguishes all 4 existing product states
    expect(resolveProductCostingState({ costing_mode: 'manual', cost_price: 1500, manual_cost_price: 1500, manual_zero_cost_confirmed: false })).toBe('manual_populated');
    expect(resolveProductCostingState({ costing_mode: 'manual', cost_price: null, manual_cost_price: null, manual_zero_cost_confirmed: false })).toBe('manual_empty');
    expect(resolveProductCostingState({ costing_mode: 'manual', cost_price: 0, manual_cost_price: null, manual_zero_cost_confirmed: false })).toBe('manual_legacy_zero');
    expect(resolveProductCostingState({ costing_mode: 'manual', cost_price: 0, manual_cost_price: 0, manual_zero_cost_confirmed: true })).toBe('manual_confirmed_zero');
    expect(resolveProductCostingState({ costing_mode: 'parts', cost_price: 1300 }, 2)).toBe('parts');
  });

  it('enforces Locked Decisions D1, D2, D3, and D4 across Desktop actor and permissions helpers', () => {
    // D1: Salesman sees NO internal manufacturing cost anywhere (including legacy flat cost_price)
    localStorage.setItem('user', JSON.stringify({ role: 'salesman', user_group_name: 'Salesman', permissions: { access_make_sales_portal: true } }));
    expect(isSalesperson()).toBe(true);
    expect(canViewCostPrice()).toBe(false);
    expect(canViewProductParts()).toBe(false);
    expect(canViewCombinedManufacturingCost()).toBe(false);
    expect(canApprovePartCost()).toBe(false);
    const salesActor = resolveDesktopPartsActor({ role: 'salesman', user_group_name: 'Salesman' });
    expect(salesActor.canViewProductParts).toBe(false);
    expect(salesActor.canViewCombinedCost).toBe(false);
    expect(salesActor.canViewCostPrice).toBe(false);

    // D3: Departmental manager defaults READ-ONLY on catalog specs & costs, sees ONLY own department
    localStorage.setItem('user', JSON.stringify({
      role: 'user',
      user_group_name: 'Metal Factory Manager',
      permissions: { make_department: 'metal', access_make_sales_portal: true, edit_own_part_specs: false, edit_own_part_cost: false },
    }));
    expect(isSalesperson()).toBe(false);
    expect(canViewCostPrice()).toBe(false); // Never combined or legacy flat cost
    expect(canEditOwnPartSpecs()).toBe(false);
    expect(canEditOwnPartCost()).toBe(false);
    expect(canApprovePartCost()).toBe(false);
    const metalReadOnly = resolveDesktopPartsActor({
      role: 'user',
      user_group_name: 'Metal Factory Manager',
      permissions: { make_department: 'metal', edit_own_part_specs: false, edit_own_part_cost: false },
    });
    expect(metalReadOnly.allowedDepartments).toEqual(['metal']);
    expect(metalReadOnly.editableSpecDepartments).toEqual([]);
    expect(metalReadOnly.editableCostDepartments).toEqual([]);
    expect(metalReadOnly.canApprovePartCost).toBe(false);
    expect(metalReadOnly.canUpdatePartStatus).toBe(true);

    // D3 separate grants: cost-only vs spec-only
    const metalCostOnly = resolveDesktopPartsActor({
      role: 'user',
      user_group_name: 'Metal Factory Manager',
      permissions: { make_department: 'metal', edit_own_part_specs: false, edit_own_part_cost: true },
    });
    expect(metalCostOnly.editableSpecDepartments).toEqual([]);
    expect(metalCostOnly.editableCostDepartments).toEqual(['metal']);
    expect(metalCostOnly.canApprovePartCost).toBe(false); // D2: proposals only

    // D2: Designer & Admin approve immediately
    const designer = resolveDesktopPartsActor({ role: 'furniture_designer', user_group_name: 'Furniture Designer' });
    expect(designer.canApprovePartCost).toBe(true);
    expect(designer.editableSpecDepartments).toEqual(['metal', 'wooden', 'fabric']);
    expect(designer.editableCostDepartments).toEqual(['metal', 'wooden', 'fabric']);
    expect(designer.canUpdatePartStatus).toBe(false);

    // D4: Main Factory Manager retains combined cost & consolidated worksheets
    localStorage.setItem('user', JSON.stringify({ role: 'factory_manager', user_group_name: 'Factory Manager', permissions: {} }));
    expect(isMainFactoryManager()).toBe(true);
    expect(canViewCostPrice()).toBe(true);
    expect(canViewCombinedManufacturingCost()).toBe(true);
    const mainFm = resolveDesktopPartsActor({ role: 'factory_manager', user_group_name: 'Factory Manager' });
    expect(mainFm.allowedDepartments).toEqual(['metal', 'wooden', 'fabric']);
    expect(mainFm.canViewCombinedCost).toBe(true);
    expect(mainFm.canGenerateConsolidatedWorksheet).toBe(true);
    expect(mainFm.canApprovePartCost).toBe(false);
  });

  it('renders departmental worksheet HTML without leaking sibling department costs', () => {
    const html = renderDesktopWorksheetHtml({
      title: 'Metal Department — Production Worksheet',
      departmentLabel: 'METAL Department',
      mode: 'metal',
      generatedBy: 'Metal Mgr',
      canViewCombinedCost: false,
      rows: [
        {
          order_number: 'MAKE-2026-001',
          customer_name: 'Dhaka Office',
          product_name: 'Worked Example Sofa',
          department: 'metal',
          part_name: 'MS Frame',
          ordered_quantity: 5,
          quantity_per_product: 2,
          required_quantity: 10,
          unit_cost_price: 500,
          cost_per_product: 1000,
          total_cost_price: 5000,
          production_status: 'pending',
        },
      ],
    });
    expect(html).toContain('৳5,000.00');
    expect(html).toContain('৳500.00/unit');
    expect(html).toContain('৳1,000.00/prod');
    expect(html).not.toContain('Combined Manufacturing Cost');
  });
});
