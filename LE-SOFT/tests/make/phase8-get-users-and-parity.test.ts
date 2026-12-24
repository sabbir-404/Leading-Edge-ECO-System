import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  calculateOrderPartMetrics,
  calculateProductPartsCost,
  resolveProductCostingState,
} from '../../src/utils/makeProductParts';

describe('Phase 8 — Desktop DT-OBS-1 Error Formatting & Cross-Platform Formula Parity', () => {
  it('DT-OBS-1: get-users IPC handler wraps PostgREST plain error objects into Error instances', () => {
    const ipcPath = path.resolve(__dirname, '../../electron/ipc-handlers.ts');
    const src = fs.readFileSync(ipcPath, 'utf8');
    const match = src.match(/ipcMain\.handle\('get-users'[\s\S]*?\n    \}\);/);
    expect(match).not.toBeNull();
    const block = match![0];
    expect(block).toContain('requireSession()');
    expect(block).toContain("throw new Error(formatRpcErrorMessage(error, 'Failed to load users.'))");
    expect(block).not.toContain('if (error) throw error;');
  });

  it('DT-OBS-1: Dashboard isolates getUsers failure and guards Array.isArray(users)', () => {
    const dashPath = path.resolve(__dirname, '../../src/pages/Dashboard/Dashboard.tsx');
    const src = fs.readFileSync(dashPath, 'utf8');
    expect(src).toContain('Array.isArray(users)');
    expect(src).toContain("console.error('Failed to load users:'");
    expect(src).toContain("console.error('Failed to load dashboard stats:'");
    expect(src).toContain('setChatUsers([]);');
  });

  it('Parity: Metal 2×500 + Fabric 1×300 = 1300/product, 5 ordered = 6500 total', () => {
    const calc = calculateProductPartsCost([
      {
        department: 'metal',
        is_enabled: true,
        part_name: 'Frame',
        quantity_per_product: 2,
        unit_cost_price: 500,
      },
      {
        department: 'fabric',
        is_enabled: true,
        part_name: 'Cushion',
        quantity_per_product: 1,
        unit_cost_price: 300,
      },
      {
        department: 'wooden',
        is_enabled: false,
      },
    ]);

    expect(calc.valid).toBe(true);
    expect(calc.costing_mode).toBe('parts');
    expect(calc.metal_cost).toBe(1000);
    expect(calc.fabric_cost).toBe(300);
    expect(calc.wooden_cost).toBe(0);
    expect(calc.total_cost).toBe(1300);

    const metalOrder = calculateOrderPartMetrics(5, 2, 500);
    expect(metalOrder).toEqual({
      required_quantity: 10,
      cost_per_product: 1000,
      total_cost_price: 5000,
    });

    const fabricOrder = calculateOrderPartMetrics(5, 1, 300);
    expect(fabricOrder).toEqual({
      required_quantity: 5,
      cost_per_product: 300,
      total_cost_price: 1500,
    });

    expect(metalOrder.total_cost_price + fabricOrder.total_cost_price).toBe(6500);
  });

  it('Parity: decimal precision (1.5 × 333.33 = 500.00) and intentional zero-cost gating', () => {
    const decimal = calculateOrderPartMetrics(1, 1.5, 333.33);
    expect(decimal.required_quantity).toBe(1.5);
    expect(decimal.cost_per_product).toBe(500);
    expect(decimal.total_cost_price).toBe(500);

    const unconfirmedZero = calculateProductPartsCost([
      {
        department: 'metal',
        is_enabled: true,
        part_name: 'Bracket',
        quantity_per_product: 1,
        unit_cost_price: 0,
        zero_cost_confirmed: false,
      },
    ]);
    expect(unconfirmedZero.valid).toBe(false);

    const confirmedZero = calculateProductPartsCost([
      {
        department: 'metal',
        is_enabled: true,
        part_name: 'Bracket',
        quantity_per_product: 1,
        unit_cost_price: 0,
        zero_cost_confirmed: true,
      },
    ]);
    expect(confirmedZero.valid).toBe(true);
    expect(confirmedZero.total_cost).toBe(0);
  });

  it('Parity: Rev 2 costing state distinguishes populated, NULL, legacy 0.00, and confirmed 0.00', () => {
    expect(resolveProductCostingState({ cost_price: 1200 }, 0)).toBe('manual_populated');
    expect(resolveProductCostingState({ cost_price: null }, 0)).toBe('manual_empty');
    expect(resolveProductCostingState({ cost_price: 0, manual_zero_cost_confirmed: false }, 0)).toBe('manual_legacy_zero');
    expect(resolveProductCostingState({ manual_cost_price: 0, manual_zero_cost_confirmed: true }, 0)).toBe('manual_confirmed_zero');
    expect(resolveProductCostingState({ cost_price: 1200 }, 1)).toBe('parts');
  });
});
