import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Printer, RefreshCw, Search, Wrench } from 'lucide-react';
import DashboardLayout from '../../components/DashboardLayout';
import { getUser } from '../../utils/permissions';
import { MakeDrawingPreview } from '../../components/MakeDrawingPreview';
import {
  departmentLabel,
  formatPartsBDT,
  resolveDesktopPartsActor,
  type PartDepartment,
} from '../../utils/makeProductParts';

export const MakeProductParts: React.FC = () => {
  const actor = useMemo(() => resolveDesktopPartsActor(getUser()), []);
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});

  const loadData = useCallback(async () => {
    if (!actor.canViewProductParts) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      // @ts-ignore
      const res = await window.electron?.makeGetOrderedProductParts?.({
        department: deptFilter,
        status: statusFilter,
        search,
      });
      if (!res?.success) {
        setError(res?.error || 'Could not load Product Parts.');
        setItems([]);
      } else {
        setItems(res.items || []);
      }
    } catch (err: any) {
      setError(err?.message || 'Could not load Product Parts.');
    } finally {
      setLoading(false);
    }
  }, [actor.canViewProductParts, deptFilter, statusFilter, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // BUG-D4 Fix: All React hooks must run unconditionally before any early return
  const totals = useMemo(() => {
    let pending = 0, inProd = 0, done = 0, reqUnits = 0, metal = 0, wooden = 0, fabric = 0;
    for (const it of items) {
      if (it.production_status === 'completed') done++;
      else if (it.production_status === 'in_production') inProd++;
      else pending++;
      reqUnits += Number(it.required_quantity || 0);
      if (it.department === 'metal') metal += Number(it.total_cost_price || 0);
      if (it.department === 'wooden') wooden += Number(it.total_cost_price || 0);
      if (it.department === 'fabric') fabric += Number(it.total_cost_price || 0);
    }
    return { pending, inProd, done, reqUnits, metal, wooden, fabric, combined: metal + wooden + fabric };
  }, [items]);

  if (!actor.canViewProductParts) {
    return (
      <DashboardLayout title="Product Parts">
        <div style={{ padding: 28 }}>
          <div style={{ padding: 20, borderRadius: 12, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontWeight: 700 }}>
            Access Restricted: The Product Parts manufacturing module is restricted to authorized Factory Managers, Designers, and Administrators.
          </div>
        </div>
      </DashboardLayout>
    );
  }

  const handleStatusChange = async (id: number, production_status: string) => {
    try {
      // @ts-ignore
      const res = await window.electron?.makeUpdateOrderedPartStatus?.({ id, production_status });
      if (!res?.success) setError(res?.error || 'Failed to update status.');
      else await loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to update status.');
    }
  };

  // BUG-D3 Fix: Use secure main-process Electron IPC printToPDF / native print instead of blocked window.open()
  const handleWorksheetAction = async (
    mode: PartDepartment | 'consolidated',
    action: 'pdf' | 'print',
    subsetIds?: number[],
  ) => {
    const pickedIds = subsetIds && subsetIds.length > 0
      ? subsetIds
      : Object.keys(selectedIds).filter((k) => selectedIds[Number(k)]).map(Number);

    setExporting(true);
    setError('');
    setNotice('');
    try {
      // @ts-ignore
      const res = await window.electron?.makeExportPartsWorksheet?.({
        mode,
        action,
        partIds: pickedIds,
        filters: { department: deptFilter, status: statusFilter, search },
      });
      if (!res) {
        setError('Worksheet export service is unavailable.');
        return;
      }
      if (res.cancelled) return;
      if (!res.success) {
        setError(res.error || 'Could not generate manufacturing worksheet.');
        return;
      }
      setNotice(
        action === 'pdf'
          ? `Worksheet PDF saved${res.filePath ? `: ${res.filePath}` : '.'}`
          : 'Worksheet sent to printer.',
      );
    } catch (err: any) {
      setError(err?.message || 'Could not generate manufacturing worksheet.');
    } finally {
      setExporting(false);
    }
  };

  const wsMode: PartDepartment | 'consolidated' = actor.isDepartmentalManager && actor.department
    ? actor.department
    : deptFilter !== 'all'
    ? (deptFilter as PartDepartment)
    : 'consolidated';

  return (
    <DashboardLayout title="Product Parts">
      <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#ea580c', letterSpacing: 1 }}>MAKE MANUFACTURING OPERATIONS</div>
          <h1 style={{ margin: '2px 0 0', fontSize: 22, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Wrench size={20} color="#ea580c" /> Product Parts — {actor.roleLabel}
          </h1>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={loadData} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border-color, #cbd5e1)', background: 'var(--card-bg, #fff)', cursor: 'pointer', fontWeight: 700 }}>
            <RefreshCw size={15} /> Refresh
          </button>
          {actor.canGenerateDeptWorksheet && (
            <>
              <button type="button" disabled={exporting} onClick={() => handleWorksheetAction(wsMode, 'pdf')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: 'none', background: '#ea580c', color: '#fff', cursor: 'pointer', fontWeight: 700 }}>
                <Download size={15} /> Export PDF Worksheet
              </button>
              <button type="button" disabled={exporting} onClick={() => handleWorksheetAction(wsMode, 'print')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: '1px solid #cbd5e1', background: 'var(--card-bg, #fff)', color: 'inherit', cursor: 'pointer', fontWeight: 700 }}>
                <Printer size={15} /> Print
              </button>
            </>
          )}
          {actor.canGenerateConsolidatedWorksheet && (
            <button type="button" disabled={exporting} onClick={() => handleWorksheetAction('consolidated', 'pdf')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 8, border: '1px solid #ea580c', background: '#fef1e8', color: '#c2410c', cursor: 'pointer', fontWeight: 700 }}>
              <Download size={15} /> Consolidated PDF
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 16 }}>
        <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color, #e2e8f0)', background: 'var(--card-bg, #fff)' }}><small style={{ color: '#64748b', fontWeight: 700 }}>ORDERED PARTS</small><div style={{ fontSize: 20, fontWeight: 800 }}>{items.length}</div></div>
        <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color, #e2e8f0)', background: 'var(--card-bg, #fff)' }}><small style={{ color: '#64748b', fontWeight: 700 }}>PENDING / IN PROD / DONE</small><div style={{ fontSize: 18, fontWeight: 800 }}>{totals.pending} / {totals.inProd} / {totals.done}</div></div>
        <div style={{ padding: 12, borderRadius: 12, border: '1px solid var(--border-color, #e2e8f0)', background: 'var(--card-bg, #fff)' }}><small style={{ color: '#64748b', fontWeight: 700 }}>REQUIRED UNITS</small><div style={{ fontSize: 20, fontWeight: 800, color: '#ea580c' }}>{totals.reqUnits}</div></div>
        <div style={{ padding: 12, borderRadius: 12, border: '1px solid #fdba74', background: '#fef1e8' }}>
          <small style={{ color: '#c2410c', fontWeight: 700 }}>{actor.canViewCombinedCost ? 'COMBINED COST (M/W/F)' : `${(actor.department || '').toUpperCase()} COST`}</small>
          <div style={{ fontSize: 19, fontWeight: 800, color: '#c2410c' }}>
            {actor.canViewCombinedCost
              ? formatPartsBDT(totals.combined)
              : formatPartsBDT(actor.department === 'metal' ? totals.metal : actor.department === 'wooden' ? totals.wooden : totals.fabric)}
          </div>
        </div>
      </div>

      {error && <div style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', padding: 12, borderRadius: 10, marginBottom: 12, fontWeight: 600 }}>{error}</div>}
      {notice && <div style={{ background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0', padding: 12, borderRadius: 10, marginBottom: 12, fontWeight: 600 }}>{notice}</div>}

      {/* Filters */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14, alignItems: 'center' }}>
        {actor.allowedDepartments.length > 1 && (
          <div style={{ display: 'flex', gap: 6 }}>
            {['all', ...actor.allowedDepartments].map((d) => (
              <button key={d} type="button" onClick={() => setDeptFilter(d)} style={{ padding: '6px 12px', borderRadius: 999, border: '1px solid #cbd5e1', background: deptFilter === d ? '#ea580c' : 'var(--card-bg, #fff)', color: deptFilter === d ? '#fff' : 'inherit', fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>
                {d === 'all' ? 'All Parts' : `${d.charAt(0).toUpperCase() + d.slice(1)} Parts`}
              </button>
            ))}
          </div>
        )}
        <div style={{ display: 'flex', gap: 6 }}>
          {['all', 'pending', 'in_production', 'completed'].map((st) => (
            <button key={st} type="button" onClick={() => setStatusFilter(st)} style={{ padding: '6px 12px', borderRadius: 999, border: '1px solid #cbd5e1', background: statusFilter === st ? '#141517' : 'var(--card-bg, #fff)', color: statusFilter === st ? '#fff' : 'inherit', fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>
              {st === 'all' ? 'All Status' : st === 'in_production' ? 'In Production' : st.charAt(0).toUpperCase() + st.slice(1)}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, border: '1px solid #cbd5e1', borderRadius: 8, padding: '0 10px', height: 36, flex: 1, minWidth: 200 }}>
          <Search size={15} color="#64748b" />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search order, customer, product, part..." style={{ border: 'none', outline: 'none', flex: 1, background: 'transparent' }} />
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <p style={{ textAlign: 'center', padding: 32 }}>Loading ordered manufacturing parts...</p>
      ) : items.length === 0 ? (
        <div style={{ padding: 32, textAlign: 'center', borderRadius: 12, border: '1px solid var(--border-color, #e2e8f0)' }}>
          <strong>No ordered manufacturing parts found.</strong>
          <p style={{ color: '#64748b', marginTop: 4 }}>Ordered products with enabled Metal, Wooden, or Fabric components appear here automatically.</p>
        </div>
      ) : (
        <div style={{ overflowX: 'auto', border: '1px solid var(--border-color, #e2e8f0)', borderRadius: 12 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--bg-secondary, #f8fafc)', textAlign: 'left' }}>
                <th style={{ padding: 10 }}>Sel</th>
                <th style={{ padding: 10 }}>Order / Customer</th>
                <th style={{ padding: 10 }}>Product</th>
                <th style={{ padding: 10 }}>Dept</th>
                <th style={{ padding: 10 }}>Component Specs</th>
                <th style={{ padding: 10 }}>Drawing</th>
                <th style={{ padding: 10, textAlign: 'center' }}>Required Qty</th>
                <th style={{ padding: 10, textAlign: 'right' }}>Dept Cost</th>
                <th style={{ padding: 10 }}>Status &amp; Export</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} style={{ borderTop: '1px solid var(--border-color, #e2e8f0)' }}>
                  <td style={{ padding: 10 }}><input type="checkbox" checked={Boolean(selectedIds[r.id])} onChange={(e) => setSelectedIds((p) => ({ ...p, [r.id]: e.target.checked }))} /></td>
                  <td style={{ padding: 10 }}><strong>{r.order_number}</strong><div style={{ fontSize: 11.5, color: '#64748b' }}>{r.customer_name}</div></td>
                  <td style={{ padding: 10 }}><strong>{r.product_name}</strong><div style={{ fontSize: 11.5, color: '#64748b' }}>{r.product_dimensions} {r.product_color}</div></td>
                  <td style={{ padding: 10 }}><span style={{ padding: '3px 9px', borderRadius: 999, fontSize: 11, fontWeight: 800, background: r.department === 'metal' ? '#e0f2fe' : r.department === 'wooden' ? '#fef3c7' : '#fce7f3', color: r.department === 'metal' ? '#0369a1' : r.department === 'wooden' ? '#92400e' : '#9d174d' }}>{departmentLabel(r.department)}</span></td>
                  <td style={{ padding: 10 }}><strong>{r.part_name}</strong><div style={{ fontSize: 11.5, color: '#64748b' }}>{[r.material_spec, r.part_dimensions, r.color_finish, r.quality_grade].filter(Boolean).join(' · ')}</div>{r.manufacturing_notes && <div style={{ fontSize: 11, color: '#475569' }}><em>{r.manufacturing_notes}</em></div>}</td>
                  <td style={{ padding: 10 }}>
                    {r.drawing_url ? (
                      <MakeDrawingPreview url={r.drawing_url} label={`${departmentLabel(r.department)} Drawing`} compact />
                    ) : (
                      <span style={{ fontSize: 11.5, color: '#94a3b8' }}>None</span>
                    )}
                  </td>
                  <td style={{ padding: 10, textAlign: 'center' }}><strong style={{ color: '#ea580c', fontSize: 15 }}>{r.required_quantity}</strong><div style={{ fontSize: 11, color: '#64748b' }}>{r.ordered_quantity} × {r.quantity_per_product}</div></td>
                  <td style={{ padding: 10, textAlign: 'right' }}><strong>{formatPartsBDT(r.total_cost_price)}</strong><div style={{ fontSize: 11, color: '#64748b' }}>{formatPartsBDT(r.unit_cost_price)}/u</div></td>
                  <td style={{ padding: 10 }}>
                    {actor.canUpdatePartStatus ? (
                      <select value={r.production_status} onChange={(e) => handleStatusChange(r.id, e.target.value)} style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 12, fontWeight: 700 }}>
                        <option value="pending">Pending</option>
                        <option value="in_production">In Production</option>
                        <option value="completed">Completed</option>
                      </select>
                    ) : <span>{r.production_status}</span>}
                    {actor.canGenerateDeptWorksheet && (
                      <button type="button" disabled={exporting} onClick={() => handleWorksheetAction(r.department, 'pdf', [r.id])} style={{ marginLeft: 6, padding: '4px 8px', borderRadius: 6, border: '1px solid #cbd5e1', background: 'transparent', cursor: 'pointer', fontSize: 11, fontWeight: 700 }}>PDF</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </div>
    </DashboardLayout>
  );
};
export default MakeProductParts;
