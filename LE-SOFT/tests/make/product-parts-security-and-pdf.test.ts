import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  canViewCostPriceForSession,
  canViewSalePriceForSession,
  exportOrPrintPartsWorksheetHtml,
  renderMainWorksheetHtml,
  SENSITIVE_PRODUCT_COST_FIELDS,
  stripUnauthorizedProductFields,
} from '../../electron/services/make/MakeProductPartsIpcHelpers';
import {
  canEditCostPrice,
  canEditSalePrice,
  canViewCostPrice,
  canViewProductParts,
  isFurnitureDesigner,
  isMainFactoryManager,
} from '../../src/utils/permissions';
import type { UserSession } from '../../electron/session-manager';

function makeSession(overrides: Partial<UserSession> & Record<string, any>): UserSession {
  return {
    userId: 10,
    username: 'test_user',
    role: 'salesperson',
    permissions: {},
    ...overrides,
  } as UserSession;
}

describe('Phase 7A — Desktop Product Parts Security, IPC Stripping & PDF Worksheet', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('BUG-D1: IPC Session Cost Visibility & Field Stripping', () => {
    it('strictly denies cost visibility to Salesman, Salesperson, and Departmental Managers even without explicit false flags', () => {
      expect(canViewCostPriceForSession(makeSession({ role: 'salesperson', permissions: {} }))).toBe(false);
      expect(canViewCostPriceForSession(makeSession({ role: 'salesman', permissions: {} }))).toBe(false);
      expect(canViewCostPriceForSession(makeSession({ role: 'sales', permissions: {} }))).toBe(false);
      expect(canViewCostPriceForSession(makeSession({ role: 'metal_factory_manager', permissions: { make_department: 'metal' } }))).toBe(false);
      expect(canViewCostPriceForSession(makeSession({ role: 'wooden_factory_manager', permissions: { make_department: 'wooden' } }))).toBe(false);
      expect(canViewCostPriceForSession(makeSession({ role: 'fabric_factory_manager', permissions: { make_department: 'fabric' } }))).toBe(false);

      // Sale price also denied for departmental & main factory managers
      expect(canViewSalePriceForSession(makeSession({ role: 'metal_factory_manager', permissions: { make_department: 'metal' } }))).toBe(false);
      expect(canViewSalePriceForSession(makeSession({ role: 'factory_manager', permissions: {} }))).toBe(false);
    });

    it('preserves cost visibility for Admin, Superadmin, Furniture Designer, and Main Factory Manager (D4)', () => {
      expect(canViewCostPriceForSession(makeSession({ role: 'superadmin' }))).toBe(true);
      expect(canViewCostPriceForSession(makeSession({ role: 'admin' }))).toBe(true);
      expect(canViewCostPriceForSession(makeSession({ role: 'furniture_designer' }))).toBe(true);
      expect(canViewCostPriceForSession(makeSession({ role: 'factory_manager' }))).toBe(true);
    });

    it('strips ALL sensitive cost fields including manual_cost_price, costing_mode, and manual_zero_cost_confirmed when unauthorized', () => {
      const sample: Record<string, any> = {
        id: 87,
        product_code: '2309',
        product_name: 'Table Frame 50-4773',
        cost_price: 10000,
        manual_cost_price: 10000,
        costing_mode: 'manual',
        costing_state: 'manual_populated',
        manual_zero_cost_confirmed: false,
        combined_cost: 10000,
        combined_manufacturing_cost: 10000,
        total_manufacturing_cost: 10000,
        parts_summary: { metal: 5000 },
        product_parts: [{ department: 'metal', unit_cost_price: 5000 }],
        metal_cost: 5000,
        wooden_cost: 3000,
        fabric_cost: 2000,
        sale_price: 18500,
        base_price: 18500,
        price: 18500,
        max_discount_type: 'percent',
        max_discount_value: 10,
        blueprint_url: 'bp.pdf',
        product_drawing_url: 'draw.pdf',
      };

      const scrubbed = stripUnauthorizedProductFields(sample, {
        canViewCost: false,
        canViewSale: false,
        canViewMaxDiscount: false,
        canViewBlueprint: false,
        canViewProductDrawing: false,
      });

      for (const field of SENSITIVE_PRODUCT_COST_FIELDS) {
        expect(scrubbed).not.toHaveProperty(field);
      }
      expect(scrubbed).not.toHaveProperty('sale_price');
      expect(scrubbed).not.toHaveProperty('base_price');
      expect(scrubbed).not.toHaveProperty('price');
      expect(scrubbed).not.toHaveProperty('max_discount_value');
      expect(scrubbed).not.toHaveProperty('blueprint_url');
      expect(scrubbed).not.toHaveProperty('product_drawing_url');
      expect(scrubbed.product_code).toBe('2309');
    });
  });

  describe('BUG-D2: RBAC Precedence Prevents Sales/Factory Inheritance of Designer Cost-Edit', () => {
    it('prevents salesperson, salesman, main factory manager, and departmental managers from inheriting designer privileges via flags', () => {
      const restrictedRoles = [
        'salesperson',
        'salesman',
        'sales',
        'factory_manager',
        'factory manager',
        'metal_factory_manager',
        'wooden_factory_manager',
        'fabric_factory_manager',
      ];
      for (const role of restrictedRoles) {
        localStorage.setItem(
          'user',
          JSON.stringify({
            role,
            permissions: { set_make_cost_price: true, set_make_sale_price: true },
          }),
        );
        expect(isFurnitureDesigner()).toBe(false);
        expect(canEditCostPrice()).toBe(false);
        expect(canEditSalePrice()).toBe(false);
      }
    });

    it('preserves Main Factory Manager visibility while denying Salesman/Departmental flat cost', () => {
      localStorage.setItem('user', JSON.stringify({ role: 'factory_manager', permissions: {} }));
      expect(isMainFactoryManager()).toBe(true);
      expect(canViewProductParts()).toBe(true);
      expect(canViewCostPrice()).toBe(true);
      expect(canEditCostPrice()).toBe(false);

      localStorage.setItem('user', JSON.stringify({ role: 'metal_factory_manager', permissions: { make_department: 'metal' } }));
      expect(canViewProductParts()).toBe(true);
      expect(canViewCostPrice()).toBe(false);
    });
  });

  describe('BUG-D3: Secure Main-Process Worksheet PDF Export & Print', () => {
    it('renders HTML with XSS escaping, drawing badge, and departmental cost isolation', () => {
      const html = renderMainWorksheetHtml({
        title: 'Metal Department — Production Worksheet',
        departmentLabel: 'METAL Department',
        mode: 'metal',
        generatedBy: 'Metal Manager <script>alert(1)</script>',
        canViewCombinedCost: false,
        rows: [
          {
            order_number: 'MAKE-2026-001',
            customer_name: 'ACME & Co',
            product_name: 'Office Desk',
            department: 'metal',
            part_name: 'Steel Frame',
            material_spec: 'MS 16G',
            ordered_quantity: 5,
            quantity_per_product: 2,
            required_quantity: 10,
            unit_cost_price: 500,
            cost_per_product: 1000,
            total_cost_price: 5000,
            drawing_url: 'make-parts/metal/frame.pdf',
            production_status: 'pending',
          },
        ],
      });

      expect(html).not.toContain('<script>alert(1)</script>');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).toContain('Drawing: Attached');
      expect(html).toContain('5,000.00');
      expect(html).not.toContain('Combined Manufacturing Cost');
    });

    it('exports PDF via hidden BrowserWindow printToPDF and cleans up window', async () => {
      const destroy = vi.fn();
      const loadURL = vi.fn().mockResolvedValue(undefined);
      const printToPDF = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4\n%%EOF\n'));
      const writeFile = vi.fn();
      const showSaveDialog = vi.fn().mockResolvedValue({ canceled: false, filePath: '/tmp/test-worksheet.pdf' });

      const result = await exportOrPrintPartsWorksheetHtml(
        {
          html: '<html><body>Worksheet</body></html>',
          action: 'pdf',
          defaultFileName: 'LE-Worksheet-metal.pdf',
        },
        {
          showSaveDialog,
          writeFile,
          createWindow: () => ({
            loadURL,
            webContents: { printToPDF, print: vi.fn() },
            isDestroyed: () => false,
            destroy,
          }),
        },
      );

      expect(result.success).toBe(true);
      expect(result.filePath).toBe('/tmp/test-worksheet.pdf');
      expect(result.bytes).toBeGreaterThan(5);
      expect(loadURL).toHaveBeenCalledTimes(1);
      expect(printToPDF).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 'A4', landscape: true }));
      expect(writeFile).toHaveBeenCalledWith('/tmp/test-worksheet.pdf', expect.any(Buffer));
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('returns cancelled cleanly without creating BrowserWindow when save dialog is dismissed', async () => {
      const createWindow = vi.fn();
      const res = await exportOrPrintPartsWorksheetHtml(
        { html: '<html><body>Test</body></html>', action: 'pdf', defaultFileName: 'test.pdf' },
        {
          showSaveDialog: vi.fn().mockResolvedValue({ canceled: true }),
          createWindow,
        },
      );
      expect(res).toEqual({ success: false, cancelled: true });
      expect(createWindow).not.toHaveBeenCalled();
    });

    it('prints via Electron webContents.print and destroys hidden window', async () => {
      const destroy = vi.fn();
      const loadURL = vi.fn().mockResolvedValue(undefined);
      const print = vi.fn((_opts: any, cb?: (ok: boolean, reason: string) => void) => cb?.(true, ''));

      const res = await exportOrPrintPartsWorksheetHtml(
        { html: '<html><body>Print Test</body></html>', action: 'print', defaultFileName: 'print.pdf' },
        {
          createWindow: () => ({
            loadURL,
            webContents: { printToPDF: vi.fn(), print },
            isDestroyed: () => false,
            destroy,
          }),
        },
      );

      expect(res.success).toBe(true);
      expect(print).toHaveBeenCalledWith({ silent: false, printBackground: true }, expect.any(Function));
      expect(destroy).toHaveBeenCalledTimes(1);
    });
  });
});
