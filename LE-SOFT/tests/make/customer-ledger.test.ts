import { describe, it, expect } from 'vitest';
import {
  groupOrdersByCustomer,
  filterLedgerCustomers,
  formatMoney,
  MakeOrderRow,
  LedgerCustomer
} from '../../src/pages/Make/MakeCustomerLedger';

describe('MAKE Customer Ledger Business Logic & Security Tests', () => {
  const sampleOrders: MakeOrderRow[] = [
    {
      id: 1,
      customer_id: 101,
      customer_name: 'Acme Corp',
      customer_phone: '01711111111',
      customer_email: 'acme@test.com',
      order_number: 'MK-2026-001',
      created_at: '2026-10-01T10:00:00Z',
      final_price: 50000,
      money_received: 20000,
      amount_due: 30000,
    },
    {
      id: 2,
      customer_id: 101,
      customer_name: 'Acme Corp Ltd',
      customer_phone: '01711111111',
      customer_email: 'acme@test.com',
      order_number: 'MK-2026-002',
      created_at: '2026-10-15T12:00:00Z',
      final_price: 25000,
      money_received: 25000,
      amount_due: 0,
    },
    {
      id: 3,
      customer_id: null,
      customer_name: 'Beta Studio',
      customer_phone: '01822222222',
      customer_email: 'beta@test.com',
      order_number: 'MK-2026-003',
      created_at: '2026-09-20T08:00:00Z',
      sale_price: 15000,
      money_received: 5000,
      amount_due: null, // should calculate 15000 - 5000 = 10000
    },
    {
      id: 4,
      customer_id: null,
      customer_name: 'beta studio',
      customer_phone: '01822222222',
      customer_email: 'beta@test.com',
      order_number: 'MK-2026-004',
      created_at: '2026-11-01T09:00:00Z',
      custom_price: 8000,
      money_received: 0,
      amount_due: undefined, // should calculate 8000 - 0 = 8000
    },
    {
      id: 5,
      customer_id: 102,
      customer_name: 'Zara Interiors',
      customer_phone: '01933333333',
      customer_email: 'zara@test.com',
      order_number: 'MK-2026-005',
      created_at: '2026-10-25T14:00:00Z',
      final_price: '40000.50',
      money_received: '10000',
      amount_due: '30000.50',
    },
    {
      id: 6,
      customer_id: 103,
      customer_name: null,
      customer_phone: null,
      customer_email: null,
      order_number: null,
      created_at: '2026-10-20T11:00:00Z',
      final_price: 10000,
      money_received: 12000, // overpaid
      amount_due: -2000, // should clamp to 0
    }
  ];

  describe('1. Customer Grouping and Order Sorting', () => {
    it('groups orders by customer_id when present', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const acme = customers.find(c => c.key === 'id:101');
      expect(acme).toBeDefined();
      expect(acme?.orders.length).toBe(2);
      expect(acme?.orders[0].order_number).toBe('MK-2026-002'); // Newer order first
      expect(acme?.orders[1].order_number).toBe('MK-2026-001');
    });

    it('groups orders by normalized customer_name when customer_id is null', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const beta = customers.find(c => c.key === 'name:beta studio');
      expect(beta).toBeDefined();
      expect(beta?.orders.length).toBe(2);
      expect(beta?.orders[0].order_number).toBe('MK-2026-004'); // Nov 1 before Sep 20
      expect(beta?.orders[1].order_number).toBe('MK-2026-003');
    });

    it('falls back to "Customer" when customer_name is missing or whitespace', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const anon = customers.find(c => c.key === 'id:103');
      expect(anon).toBeDefined();
      expect(anon?.name).toBe('Customer');
    });

    it('sorts customer list alphabetically by name', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const names = customers.map(c => c.name);
      const sortedNames = [...names].sort((a, b) => a.localeCompare(b));
      expect(names).toEqual(sortedNames);
    });
  });

  describe('2. Financial Totals and Dues Computation', () => {
    it('accurately aggregates totals, received, and calculated dues', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      
      // Acme: 50000 + 25000 = 75000 total, 20000 + 25000 = 45000 received, 30000 + 0 = 30000 due
      const acme = customers.find(c => c.key === 'id:101')!;
      expect(acme.total).toBe(75000);
      expect(acme.received).toBe(45000);
      expect(acme.due).toBe(30000);

      // Beta Studio: fallback prices (sale_price 15000 + custom_price 8000 = 23000 total)
      // received: 5000 + 0 = 5000, calculated due: 10000 + 8000 = 18000
      const beta = customers.find(c => c.key === 'name:beta studio')!;
      expect(beta.total).toBe(23000);
      expect(beta.received).toBe(5000);
      expect(beta.due).toBe(18000);

      // Zara Interiors: string values parsed cleanly
      const zara = customers.find(c => c.key === 'id:102')!;
      expect(zara.total).toBe(40000.5);
      expect(zara.received).toBe(10000);
      expect(zara.due).toBe(30000.5);

      // Anon (id 103): overpaid negative due clamped to 0
      const anon = customers.find(c => c.key === 'id:103')!;
      expect(anon.total).toBe(10000);
      expect(anon.received).toBe(12000);
      expect(anon.due).toBe(0);
    });

    it('zeroes all financial figures when canSeeFinancials is false', () => {
      const customers = groupOrdersByCustomer(sampleOrders, false);
      for (const c of customers) {
        expect(c.total).toBe(0);
        expect(c.received).toBe(0);
        expect(c.due).toBe(0);
      }
    });
  });

  describe('3. Search Filtering and Privacy Fencing', () => {
    it('returns all customers when search is empty or whitespace', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      expect(filterLedgerCustomers(customers, '', true).length).toBe(customers.length);
      expect(filterLedgerCustomers(customers, '   ', true).length).toBe(customers.length);
    });

    it('filters by customer name case-insensitively', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const res = filterLedgerCustomers(customers, 'zArA', true);
      expect(res.length).toBe(1);
      expect(res[0].name).toBe('Zara Interiors');
    });

    it('filters by order number contained in customer orders', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const res = filterLedgerCustomers(customers, 'MK-2026-004', false);
      expect(res.length).toBe(1);
      expect(res[0].name).toBe('Beta Studio');
    });

    it('filters by phone number when canSeeContact is true', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const res = filterLedgerCustomers(customers, '01933333333', true);
      expect(res.length).toBe(1);
      expect(res[0].name).toBe('Zara Interiors');
    });

    it('DOES NOT match or leak phone number when canSeeContact is false', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const res = filterLedgerCustomers(customers, '01933333333', false);
      expect(res.length).toBe(0);
    });

    it('DOES NOT match or leak email when canSeeContact is false', () => {
      const customers = groupOrdersByCustomer(sampleOrders, true);
      const res = filterLedgerCustomers(customers, 'acme@test.com', false);
      expect(res.length).toBe(0);
    });
  });

  describe('4. Currency Formatter', () => {
    it('formats monetary values with taka symbol and proper grouping', () => {
      expect(formatMoney(0)).toBe('৳0');
      expect(formatMoney(1500)).toBe('৳1,500');
      expect(formatMoney(250000.75)).toBe('৳250,000.75');
    });
  });
});
