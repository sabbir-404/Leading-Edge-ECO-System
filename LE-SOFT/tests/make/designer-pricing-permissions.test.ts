import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MakeOrderService } from '../../electron/services/make/MakeOrderService';
import { supabase } from '../../electron/supabase';

vi.mock('../../electron/supabase', () => ({
  supabase: { from: vi.fn() }
}));

describe('MAKE designer price editing permissions', () => {
  const currentOrder = { id: 44, cost_price: 100, sale_price: 200, current_version: 1, approved_version: null, approval_status: 'awaiting_pricing', status: 'Awaiting Pricing' };

  beforeEach(() => {
    vi.clearAllMocks();
    const query: any = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ data: [{ id: 10 }], error: null }),
      update: vi.fn().mockReturnThis(),
      insert: vi.fn().mockResolvedValue({ error: null }),
      maybeSingle: vi.fn().mockResolvedValue({ data: currentOrder, error: null })
    };
    vi.mocked(supabase.from).mockReturnValue(query);
  });

  it('does not let sales or factory price edits through even when their group has stale allow flags', async () => {
    for (const role of ['salesperson', 'factory_manager']) {
      const result = await MakeOrderService.saveDesignerSpecsAndPricing({
        orderId: 44,
        items: [{ id: 10, quantity: 2, item_cost_price: 100, item_sale_price: 200 }],
        actorSession: { userId: 7, username: 'staff', fullName: 'Staff', role, permissions: { set_make_cost_price: true, set_make_sale_price: true } }
      });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/cannot edit order cost or sale prices/i);
    }
  });

  it('honors group revocation for a furniture designer before any writes', async () => {
    const result = await MakeOrderService.saveDesignerSpecsAndPricing({
      orderId: 44,
      costPrice: 125,
      salePrice: 200,
      actorSession: { userId: 8, username: 'designer', fullName: 'Designer', role: 'furniture_designer', permissions: { set_make_cost_price: false, set_make_sale_price: false } }
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('cannot edit order cost prices');
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
