import React, { useEffect, useMemo, useState } from 'react';
import { X, Save, Layers, CheckCircle2, XCircle, Upload } from 'lucide-react';
import { MakeDrawingPreview } from '../../../components/MakeDrawingPreview';
import {
  calculateProductPartsCost,
  formatPartsBDT,
  roundMoney,
  type PartDepartment,
  type ProductCostingState,
  type ProductPartInput,
} from '../../../utils/makeProductParts';

interface ProductPartsPanelProps {
  isOpen: boolean;
  productId: number;
  productName: string;
  productCode?: string;
  onClose: () => void;
  onSaved?: () => void;
}

const DEPT_CONFIG: Array<{
  key: PartDepartment;
  label: string;
  materialLabel: string;
  finishLabel: string;
  badgeBg: string;
  badgeFg: string;
}> = [
  { key: 'metal', label: 'Metal Part', materialLabel: 'Metal Material & Specification', finishLabel: 'Quality / Finish', badgeBg: '#e0f2fe', badgeFg: '#0369a1' },
  { key: 'wooden', label: 'Wooden Part', materialLabel: 'Wood Type & Material Specification', finishLabel: 'Quality / Finish', badgeBg: '#fef3c7', badgeFg: '#92400e' },
  { key: 'fabric', label: 'Fabric Part', materialLabel: 'Fabric Type & Material Specification', finishLabel: 'Colour & Finish', badgeBg: '#fce7f3', badgeFg: '#9d174d' },
];

function emptyPart(dept: PartDepartment): ProductPartInput {
  return {
    department: dept,
    is_enabled: false,
    part_name: '',
    material_spec: '',
    dimensions: '',
    color_finish: '',
    quality_grade: '',
    quantity_per_product: 1,
    unit_cost_price: '',
    zero_cost_confirmed: false,
    pending_unit_cost_price: null,
    cost_approval_status: 'approved',
    cost_proposed_by: null,
    drawing_url: '',
    attachment_urls: [],
    manufacturing_notes: '',
  };
}

export const ProductPartsPanel: React.FC<ProductPartsPanelProps> = ({
  isOpen,
  productId,
  productName,
  productCode,
  onClose,
  onSaved,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingDept, setUploadingDept] = useState<PartDepartment | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [allowedDepts, setAllowedDepts] = useState<PartDepartment[]>(['metal', 'wooden', 'fabric']);
  const [editableDepts, setEditableDepts] = useState<PartDepartment[]>([]);
  const [editableSpecDepts, setEditableSpecDepts] = useState<PartDepartment[]>([]);
  const [editableCostDepts, setEditableCostDepts] = useState<PartDepartment[]>([]);
  const [canApprovePartCost, setCanApprovePartCost] = useState(false);
  const [canViewCombined, setCanViewCombined] = useState(false);
  const [costingState, setCostingState] = useState<ProductCostingState>('manual_empty');
  const [manualCost, setManualCost] = useState('');
  const [manualZeroConfirmed, setManualZeroConfirmed] = useState(false);
  const [parts, setParts] = useState<Record<PartDepartment, ProductPartInput>>({
    metal: emptyPart('metal'),
    wooden: emptyPart('wooden'),
    fabric: emptyPart('fabric'),
  });

  const hydrate = (res: any) => {
    setAllowedDepts(res.allowed_departments || []);
    setEditableDepts(res.editable_departments || []);
    setEditableSpecDepts(res.editable_spec_departments || res.editable_departments || []);
    setEditableCostDepts(res.editable_cost_departments || res.editable_departments || []);
    setCanApprovePartCost(Boolean(res.can_approve_part_cost));
    setCanViewCombined(Boolean(res.can_view_combined_cost));
    setCostingState((res.costing_state as ProductCostingState) || 'manual_empty');
    setManualCost(res.manual_cost_price != null ? String(res.manual_cost_price) : '');
    setManualZeroConfirmed(Boolean(res.manual_zero_cost_confirmed));
    const next: Record<PartDepartment, ProductPartInput> = {
      metal: emptyPart('metal'),
      wooden: emptyPart('wooden'),
      fabric: emptyPart('fabric'),
    };
    for (const p of res.product_parts || []) {
      if (p?.department && next[p.department as PartDepartment]) {
        const rawUnit = p.unit_cost_price !== undefined ? p.unit_cost_price : p.cost_price;
        next[p.department as PartDepartment] = {
          ...emptyPart(p.department),
          ...p,
          unit_cost_price: rawUnit != null ? String(rawUnit) : '',
          quantity_per_product: p.quantity_per_product ?? 1,
        };
      }
    }
    setParts(next);
  };

  const loadParts = async () => {
    if (!productId) return;
    setLoading(true);
    setError('');
    try {
      // @ts-ignore
      const res = await window.electron?.makeGetProductParts?.(productId);
      if (!res?.success) {
        setError(res?.error || 'Could not load product manufacturing parts.');
        return;
      }
      hydrate(res);
    } catch (err: any) {
      setError(err?.message || 'Could not load product manufacturing parts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !productId) return;
    setSuccess('');
    loadParts();
  }, [isOpen, productId]);

  const liveCalc = useMemo(
    () => calculateProductPartsCost([parts.metal, parts.wooden, parts.fabric], manualCost, manualZeroConfirmed),
    [parts, manualCost, manualZeroConfirmed],
  );

  if (!isOpen) return null;

  const updatePart = (dept: PartDepartment, field: keyof ProductPartInput, value: any) => {
    setParts((prev) => ({ ...prev, [dept]: { ...prev[dept], [field]: value } }));
  };

  const handleUploadDrawing = async (dept: PartDepartment) => {
    setError('');
    setSuccess('');
    setUploadingDept(dept);
    try {
      // @ts-ignore
      const res = await window.electron?.makeUploadPartDrawing?.({ productId, department: dept });
      if (!res || res.canceled) return;
      if (!res.success || !res.url) {
        setError(res.error || 'Could not upload technical drawing.');
        return;
      }
      updatePart(dept, 'drawing_url', res.url);
      setSuccess(`Drawing uploaded for ${dept} component. Save to persist.`);
    } catch (err: any) {
      setError(err?.message || 'Could not upload technical drawing.');
    } finally {
      setUploadingDept(null);
    }
  };

  const handleDecideProposal = async (dept: PartDepartment, decision: 'approve' | 'reject') => {
    setError('');
    setSuccess('');
    setSaving(true);
    try {
      // @ts-ignore
      const res = await window.electron?.makeDecideProductPartCost?.({ productId, department: dept, decision });
      if (!res?.success) {
        setError(res?.error || 'Could not process cost proposal decision.');
        return;
      }
      setSuccess(decision === 'approve' ? 'Component cost proposal approved.' : 'Component cost proposal rejected.');
      await loadParts();
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Could not process cost proposal decision.');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    setError('');
    setSuccess('');
    if (canApprovePartCost && !liveCalc.valid) {
      setError(liveCalc.error || 'Please fix costing validation errors.');
      return;
    }

    const partsPayload = editableDepts.map((dept) => {
      const p = parts[dept];
      const canSpec = editableSpecDepts.includes(dept);
      const canCost = editableCostDepts.includes(dept);
      const item: Record<string, any> = { department: dept };
      if (canSpec) {
        item.is_enabled = Boolean(p.is_enabled);
        item.part_name = p.part_name || '';
        item.material_spec = p.material_spec || '';
        item.dimensions = p.dimensions || '';
        item.color_finish = p.color_finish || '';
        item.quality_grade = p.quality_grade || '';
        item.quantity_per_product = Number(p.quantity_per_product) || 1;
        item.drawing_url = p.drawing_url || '';
        item.attachment_urls = p.attachment_urls || [];
        item.manufacturing_notes = p.manufacturing_notes || '';
      }
      if (canCost) {
        item.unit_cost_price = String(p.unit_cost_price ?? '').trim() === '' ? null : Number(p.unit_cost_price);
        item.zero_cost_confirmed = Boolean(p.zero_cost_confirmed);
      }
      return item;
    });

    setSaving(true);
    try {
      const hasManual = String(manualCost || '').trim() !== '';
      // @ts-ignore
      const res = await window.electron?.makeSaveProductParts?.({
        productId,
        parts: partsPayload,
        manual_cost_price: canApprovePartCost && hasManual ? Number(manualCost) : null,
        manual_zero_cost_confirmed: canApprovePartCost ? manualZeroConfirmed : false,
      });
      if (!res?.success) {
        setError(res?.error || 'Could not save product parts.');
        return;
      }
      setSuccess(
        canApprovePartCost
          ? 'Product manufacturing parts and costing updated.'
          : 'Departmental update saved. Unit cost changes are pending Admin/Designer approval.',
      );
      await loadParts();
      onSaved?.();
    } catch (err: any) {
      setError(err?.message || 'Could not save product parts.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(15,23,42,0.58)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 860, maxHeight: '90vh', background: 'var(--card-bg, #fff)', color: 'var(--text-primary, #141517)', borderRadius: 16, display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--border-color, #e2e8f0)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid var(--border-color, #e2e8f0)' }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#ea580c', letterSpacing: 0.8 }}>PRODUCT MANUFACTURING PARTS &amp; COSTING</div>
            <h3 style={{ margin: '2px 0 0', fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Layers size={18} color="#ea580c" /> {productName} {productCode ? `(${productCode})` : ''}
            </h3>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit' }}><X size={20} /></button>
        </div>

        <div style={{ padding: 20, overflowY: 'auto', flex: 1 }}>
          {error && <div style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', padding: '10px 12px', borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 600 }}>{error}</div>}
          {success && <div style={{ background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0', padding: '10px 12px', borderRadius: 8, marginBottom: 12, fontSize: 13, fontWeight: 600 }}>{success}</div>}

          {loading ? (
            <p style={{ textAlign: 'center', padding: 24 }}>Loading component costing...</p>
          ) : (
            <>
              {canViewCombined && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginBottom: 16 }}>
                  <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--border-color, #e2e8f0)' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b' }}>METAL / PRODUCT</div>
                    <strong style={{ fontSize: 16 }}>{parts.metal.is_enabled ? formatPartsBDT(liveCalc.metal_cost) : '—'}</strong>
                  </div>
                  <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--border-color, #e2e8f0)' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b' }}>WOODEN / PRODUCT</div>
                    <strong style={{ fontSize: 16 }}>{parts.wooden.is_enabled ? formatPartsBDT(liveCalc.wooden_cost) : '—'}</strong>
                  </div>
                  <div style={{ padding: 10, borderRadius: 10, border: '1px solid var(--border-color, #e2e8f0)' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b' }}>FABRIC / PRODUCT</div>
                    <strong style={{ fontSize: 16 }}>{parts.fabric.is_enabled ? formatPartsBDT(liveCalc.fabric_cost) : '—'}</strong>
                  </div>
                  <div style={{ padding: 10, borderRadius: 10, border: '1px solid #fdba74', background: '#fef1e8' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: '#c2410c' }}>TOTAL MFG COST ({liveCalc.costing_mode === 'parts' ? 'PARTS' : 'MANUAL'})</div>
                    <strong style={{ fontSize: 16, color: '#c2410c' }}>{liveCalc.total_cost !== null ? formatPartsBDT(liveCalc.total_cost) : 'Unset'}</strong>
                  </div>
                </div>
              )}

              {DEPT_CONFIG.filter((d) => allowedDepts.includes(d.key)).map((d) => {
                const p = parts[d.key];
                const canSpec = editableSpecDepts.includes(d.key);
                const canCost = editableCostDepts.includes(d.key);
                const cpp = p.is_enabled ? roundMoney((Number(p.quantity_per_product) || 0) * (Number(p.unit_cost_price) || 0)) : 0;
                return (
                  <div key={d.key} style={{ border: `1px solid ${p.is_enabled ? '#fdba74' : 'var(--border-color, #e2e8f0)'}`, borderRadius: 12, padding: 14, marginBottom: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: canSpec ? 'pointer' : 'default', fontWeight: 700 }}>
                        <input type="checkbox" checked={p.is_enabled} disabled={!canSpec} onChange={(e) => updatePart(d.key, 'is_enabled', e.target.checked)} />
                        <span style={{ background: d.badgeBg, color: d.badgeFg, padding: '3px 10px', borderRadius: 999, fontSize: 11, fontWeight: 800 }}>{d.label}</span>
                        <span>{p.is_enabled ? 'Available (Yes)' : 'Not Used (No)'}</span>
                      </label>
                      {p.is_enabled && (
                        <strong style={{ color: '#ea580c', fontSize: 13 }}>
                          {p.quantity_per_product || 1} × {formatPartsBDT(p.unit_cost_price)} = {formatPartsBDT(cpp)} / product
                        </strong>
                      )}
                    </div>

                    {p.cost_approval_status === 'pending_approval' && p.pending_unit_cost_price != null && (
                      <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: '#fff7ed', border: '1px solid #fdba74', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12.5 }}>
                        <span style={{ color: '#9a3412' }}>
                          <strong>Pending Proposal:</strong> {formatPartsBDT(p.pending_unit_cost_price)} / unit by {p.cost_proposed_by || 'Department Manager'} (active cost remains {formatPartsBDT(p.unit_cost_price)})
                        </span>
                        {canApprovePartCost && (
                          <span style={{ display: 'inline-flex', gap: 6 }}>
                            <button type="button" disabled={saving} onClick={() => handleDecideProposal(d.key, 'approve')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 6, border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>
                              <CheckCircle2 size={13} /> Approve
                            </button>
                            <button type="button" disabled={saving} onClick={() => handleDecideProposal(d.key, 'reject')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 6, border: '1px solid #dc2626', background: '#fff', color: '#dc2626', fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>
                              <XCircle size={13} /> Reject
                            </button>
                          </span>
                        )}
                      </div>
                    )}

                    {(p.is_enabled || p.cost_approval_status === 'pending_approval') && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10, marginTop: 12 }}>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Part Name / Description *</label><input type="text" disabled={!canSpec} value={p.part_name || ''} onChange={(e) => updatePart(d.key, 'part_name', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>{d.materialLabel}</label><input type="text" disabled={!canSpec} value={p.material_spec || ''} onChange={(e) => updatePart(d.key, 'material_spec', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Dimensions</label><input type="text" disabled={!canSpec} value={p.dimensions || ''} onChange={(e) => updatePart(d.key, 'dimensions', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>{d.finishLabel}</label><input type="text" disabled={!canSpec} value={p.color_finish || ''} onChange={(e) => updatePart(d.key, 'color_finish', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Quality / Grade</label><input type="text" disabled={!canSpec} value={p.quality_grade || ''} onChange={(e) => updatePart(d.key, 'quality_grade', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Qty Per Finished Product *</label><input type="number" step="0.01" min="0.01" disabled={!canSpec} value={String(p.quantity_per_product ?? 1)} onChange={(e) => updatePart(d.key, 'quantity_per_product', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>{canApprovePartCost ? 'Unit Cost Per Component (BDT) *' : 'Proposed Unit Cost (BDT)'}</label><input type="number" step="0.01" min="0" disabled={!canCost} value={String(p.unit_cost_price ?? '')} onChange={(e) => updatePart(d.key, 'unit_cost_price', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                        <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                            <input type="checkbox" disabled={!canCost} checked={Boolean(p.zero_cost_confirmed)} onChange={(e) => updatePart(d.key, 'zero_cost_confirmed', e.target.checked)} />
                            Confirm intentional ৳0.00 cost
                          </label>
                        </div>
                        <div style={{ gridColumn: 'span 2' }}>
                          <label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Technical Drawing / Reference</label>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <input type="text" disabled={!canSpec} value={p.drawing_url || ''} onChange={(e) => updatePart(d.key, 'drawing_url', e.target.value)} placeholder="Upload PDF/DXF/Image or enter secure reference" style={{ flex: 1, minWidth: 220, padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} />
                            {canSpec && (
                              <button type="button" disabled={uploadingDept === d.key || saving} onClick={() => handleUploadDrawing(d.key)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 8, border: '1px solid #cbd5e1', background: 'var(--bg-secondary, #f8fafc)', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
                                <Upload size={14} /> {uploadingDept === d.key ? 'Uploading...' : 'Upload Drawing'}
                              </button>
                            )}
                            {p.drawing_url && (
                              <MakeDrawingPreview url={p.drawing_url} label={`${d.label} Drawing`} compact />
                            )}
                          </div>
                        </div>
                        <div style={{ gridColumn: 'span 2' }}><label style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>Manufacturing Notes</label><textarea rows={2} disabled={!canSpec} value={p.manufacturing_notes || ''} onChange={(e) => updatePart(d.key, 'manufacturing_notes', e.target.value)} style={{ width: '100%', padding: 8, borderRadius: 8, border: '1px solid #cbd5e1' }} /></div>
                      </div>
                    )}
                  </div>
                );
              })}

              {canApprovePartCost && !parts.metal.is_enabled && !parts.wooden.is_enabled && !parts.fabric.is_enabled && (
                <div style={{ border: '1px dashed #fdba74', borderRadius: 12, padding: 14, background: '#fff7ed' }}>
                  <strong>Direct Manual Costing (No Parts Enabled)</strong>
                  <p style={{ fontSize: 12.5, color: costingState === 'manual_legacy_zero' ? '#9a3412' : '#64748b', margin: '4px 0 8px' }}>
                    {costingState === 'manual_legacy_zero'
                      ? 'No verified costing is currently set. Enter a direct manual cost, confirm intentional ৳0.00, or enable manufacturing parts above.'
                      : 'Enter the direct manufacturing cost for this product (leave blank if unset; preserved separately if switching to Parts):'}
                  </p>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input type="number" step="0.01" min="0" value={manualCost} onChange={(e) => setManualCost(e.target.value)} placeholder="Unset" style={{ width: 240, padding: 8, borderRadius: 8, border: '1px solid #fdba74', fontWeight: 700 }} />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <input type="checkbox" checked={manualZeroConfirmed} onChange={(e) => setManualZeroConfirmed(e.target.checked)} />
                      Confirm intentional ৳0.00 manual cost
                    </label>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, padding: '14px 20px', borderTop: '1px solid var(--border-color, #e2e8f0)' }}>
          <button type="button" onClick={onClose} style={{ padding: '8px 16px', borderRadius: 8, border: '1px solid #cbd5e1', background: 'transparent', cursor: 'pointer', fontWeight: 700 }}>Close</button>
          {editableDepts.length > 0 && (
            <button type="button" disabled={saving} onClick={handleSave} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', borderRadius: 8, border: 'none', background: '#ea580c', color: '#fff', cursor: 'pointer', fontWeight: 700 }}>
              <Save size={15} /> {saving ? 'Saving...' : (canApprovePartCost ? 'Save Parts & Costing' : 'Submit Department Update')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
