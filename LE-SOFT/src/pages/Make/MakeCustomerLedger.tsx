import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowUpRight, RefreshCw, Search, UserRound } from 'lucide-react';
import DashboardLayout from '../../components/DashboardLayout';
import { useAutoRefresh } from '../../hooks/useAutoRefresh';
import { canViewCustomerContact, canViewCustomerFinancials, getUser, hasPerm } from '../../utils/permissions';
import './MakeCustomerLedger.css';

export interface MakeOrderRow {
  id: number;
  customer_id?: number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_email?: string | null;
  order_number?: string | null;
  status?: string | null;
  current_stage?: string | null;
  created_at?: string | null;
  final_price?: number | string | null;
  sale_price?: number | string | null;
  custom_price?: number | string | null;
  money_received?: number | string | null;
  amount_due?: number | string | null;
}

export interface LedgerCustomer {
  key: string;
  name: string;
  phone?: string;
  email?: string;
  orders: MakeOrderRow[];
  total: number;
  received: number;
  due: number;
}

export const formatMoney = (value: number) => `৳${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const money = formatMoney;

export function groupOrdersByCustomer(orders: MakeOrderRow[], canSeeFinancials: boolean): LedgerCustomer[] {
  const grouped = new Map<string, LedgerCustomer>();
  for (const order of orders) {
    const name = String(order.customer_name || 'Customer').trim() || 'Customer';
    const key = order.customer_id ? `id:${order.customer_id}` : `name:${name.toLocaleLowerCase()}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { key, name, phone: order.customer_phone || '', email: order.customer_email || '', orders: [], total: 0, received: 0, due: 0 };
      grouped.set(key, entry);
    }
    entry.orders.push(order);
    if (canSeeFinancials) {
      const total = Number(order.final_price ?? order.sale_price ?? order.custom_price ?? 0) || 0;
      const received = Number(order.money_received || 0) || 0;
      const due = order.amount_due === null || order.amount_due === undefined
        ? Math.max(0, total - received)
        : Math.max(0, Number(order.amount_due) || 0);
      entry.total += total;
      entry.received += received;
      entry.due += due;
    }
  }
  return Array.from(grouped.values()).map((customer) => ({
    ...customer,
    orders: customer.orders.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export function filterLedgerCustomers(customers: LedgerCustomer[], search: string, canSeeContact: boolean): LedgerCustomer[] {
  const query = search.trim().toLocaleLowerCase();
  if (!query) return customers;
  return customers.filter((customer) => {
    return customer.name.toLocaleLowerCase().includes(query)
      || (canSeeContact && `${customer.phone} ${customer.email}`.toLocaleLowerCase().includes(query))
      || customer.orders.some((order) => String(order.order_number || order.id).toLocaleLowerCase().includes(query));
  });
}

const MakeCustomerLedger: React.FC = () => {
  const navigate = useNavigate();
  const role = String(getUser().role || localStorage.getItem('user_role') || '').toLowerCase();
  const isFactoryManager = ['factory_manager', 'factory manager', 'factory'].includes(role);
  const permitted = !isFactoryManager && hasPerm('view_customer_ledger');
  const canSeeContact = !isFactoryManager && canViewCustomerContact();
  const canSeeFinancials = !isFactoryManager && (canViewCustomerFinancials() || hasPerm('view_customer_ledger'));
  const [orders, setOrders] = useState<MakeOrderRow[]>([]);
  const [loading, setLoading] = useState(permitted);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'due' | 'settled'>('all');

  const load = useCallback(async () => {
    if (!permitted) return;
    setLoading(true);
    setError('');
    try {
      const result = await window.electron?.getMakeOrders?.();
      if (!Array.isArray(result)) throw new Error('The MAKE order service returned an unexpected response.');
      setOrders(result);
    } catch (cause: any) {
      setError(cause?.message || 'MAKE customer ledgers could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [permitted]);

  useEffect(() => { void load(); }, [load]);
  useAutoRefresh(['make_orders', 'make_order_payments'], load);

  const customers = useMemo(() => groupOrdersByCustomer(orders, canSeeFinancials), [orders, canSeeFinancials]);
  const filtered = useMemo(() => {
    const base = filterLedgerCustomers(customers, search, canSeeContact);
    if (!canSeeFinancials || balanceFilter === 'all') return base;
    if (balanceFilter === 'due') return base.filter(c => c.due > 0.005);
    return base.filter(c => c.due <= 0.005);
  }, [customers, search, canSeeContact, canSeeFinancials, balanceFilter]);
  const totalOrderValue = useMemo(() => customers.reduce((sum, row) => sum + row.total, 0), [customers]);
  const totalReceived = useMemo(() => customers.reduce((sum, row) => sum + row.received, 0), [customers]);
  const totalDue = useMemo(() => customers.reduce((sum, row) => sum + row.due, 0), [customers]);

  return (
    <DashboardLayout title="MAKE Customer Ledger">
      <main className="make-customer-ledger-page" data-tutorial="make-customer-ledger">
        <header className="make-customer-ledger-heading">
          <div>
            <span className="make-customer-ledger-kicker">MAKE ACCOUNTS</span>
            <h1>Customer Ledger</h1>
            <p>Customer balances and order history recorded through MAKE only.</p>
          </div>
          {permitted && <button className="make-ledger-refresh" type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'is-spinning' : ''} /> Refresh</button>}
        </header>

        {!permitted ? (
          <section className="make-ledger-state"><AlertCircle size={24} /><strong>Permission required</strong><span>Your user group needs the “View Customer Ledgers & Balances” permission.</span></section>
        ) : error ? (
          <section className="make-ledger-state is-error"><AlertCircle size={24} /><strong>Ledger unavailable</strong><span>{error}</span><button type="button" onClick={() => void load()}>Try again</button></section>
        ) : (
          <>
            <section className="make-ledger-summary" aria-label="MAKE ledger summary">
              <article><span>MAKE customers</span><strong>{loading ? '…' : customers.length.toLocaleString()}</strong></article>
              <article><span>MAKE orders</span><strong>{loading ? '…' : orders.length.toLocaleString()}</strong></article>
              {canSeeFinancials && <article><span>Total order value</span><strong>{loading ? '…' : money(totalOrderValue)}</strong></article>}
              {canSeeFinancials && <article><span>Total received</span><strong style={{ color: '#059669' }}>{loading ? '…' : money(totalReceived)}</strong></article>}
              {canSeeFinancials && <article><span>Outstanding balance</span><strong style={{ color: totalDue > 0 ? '#dc2626' : '#059669' }}>{loading ? '…' : money(totalDue)}</strong></article>}
            </section>

            <section className="make-ledger-list-panel" aria-labelledby="make-ledger-list-title">
              <div className="make-ledger-list-heading">
                <div>
                  <h2 id="make-ledger-list-title">MAKE customers</h2>
                  <p>Customer account totals include MAKE orders and payments only.</p>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  {canSeeFinancials && (
                    <div role="group" aria-label="Filter customers by balance" style={{ display: 'inline-flex', gap: '4px' }}>
                      {(['all', 'due', 'settled'] as const).map(f => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => setBalanceFilter(f)}
                          style={{
                            padding: '6px 10px',
                            borderRadius: '999px',
                            border: `1px solid ${balanceFilter === f ? 'var(--accent-color)' : 'var(--border-color)'}`,
                            background: balanceFilter === f ? 'rgba(232,95,0,0.12)' : 'transparent',
                            color: balanceFilter === f ? 'var(--accent-color)' : 'var(--text-secondary)',
                            fontSize: '0.78rem',
                            fontWeight: 700,
                            cursor: 'pointer'
                          }}
                        >
                          {f === 'all' ? 'All' : f === 'due' ? 'Balance Due' : 'Settled'}
                        </button>
                      ))}
                    </div>
                  )}
                  <label className="make-ledger-search"><Search size={16} aria-hidden="true" /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={canSeeContact ? 'Search customer, phone, or order' : 'Search customer or order'} aria-label="Search MAKE customer ledgers" /></label>
                </div>
              </div>
              {loading ? <div className="make-ledger-state">Loading customer ledgers…</div> : filtered.length === 0 ? <div className="make-ledger-state"><UserRound size={24} /><strong>{search ? 'No matching customers' : 'No MAKE customer orders yet'}</strong><span>{search ? 'Try a different customer or order number.' : 'Customer accounts will appear after a MAKE order is recorded.'}</span></div> : (
                <div className="make-ledger-customer-list">
                  {filtered.map((customer) => (
                    <article className="make-ledger-customer-card" key={customer.key}>
                      <div className="make-ledger-customer-main">
                        <span className="make-ledger-avatar"><UserRound size={18} /></span>
                        <div className="make-ledger-customer-copy"><h3>{customer.name}</h3>{canSeeContact && <p>{[customer.phone, customer.email].filter(Boolean).join(' · ') || 'No contact details'}</p>}<small>{customer.orders.length} MAKE order{customer.orders.length === 1 ? '' : 's'}</small></div>
                        {canSeeFinancials && <div className="make-ledger-due"><small>Balance due</small><strong>{money(customer.due)}</strong></div>}
                        <button type="button" className="make-ledger-open" onClick={() => navigate('/make/track')} aria-label={`Open MAKE orders for ${customer.name}`}><span>Orders</span><ArrowUpRight size={15} /></button>
                      </div>
                      <div className="make-ledger-orders">
                        {customer.orders.slice(0, 4).map((order) => (
                          <div className="make-ledger-order-row" key={order.id}>
                            <div><strong>{order.order_number || `#${order.id}`}</strong><small>{order.current_stage || order.status || 'Status unavailable'} · {order.created_at ? new Date(order.created_at).toLocaleDateString() : 'Date unavailable'}</small></div>
                            {canSeeFinancials && <div className="make-ledger-order-due"><small>Due</small><strong>{money(Number(order.amount_due ?? Math.max(0, Number(order.final_price ?? order.sale_price ?? order.custom_price ?? 0) - Number(order.money_received || 0))) || 0)}</strong></div>}
                          </div>
                        ))}
                        {customer.orders.length > 4 && <p className="make-ledger-more">And {customer.orders.length - 4} more MAKE orders</p>}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </DashboardLayout>
  );
};

export default MakeCustomerLedger;
