import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Printer, ArrowLeft, Download, Edit2 } from 'lucide-react';
import { resolveImageSrc } from '../../utils/imageSrc';
import { getPrintPageSize } from '../../utils/printPageSize';
import { canManageAllQuotations, canWriteQuotations, getUser } from '../../utils/permissions';
import { useToast } from '../../context/ToastContext';
import {
  calculateQuotationTotals,
  normalizeQuotationDisplaySettings,
} from '../../utils/quotationMath';
import logoBlack from '../../assets/logo-black.png';
import './Quotation.css';

// ── Safe inline formatter (no raw HTML injection) ─────────────────────────────
function renderStarBoldSegments(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(/(\*[^*\n]+\*)/g);
  return parts.map((part, idx) => {
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) {
      return <strong key={`${keyPrefix}-b-${idx}`}>{part.slice(1, -1)}</strong>;
    }
    return <Fragment key={`${keyPrefix}-t-${idx}`}>{part}</Fragment>;
  });
}

export function renderBold(input: string, allowBasicBoldTags = true): ReactNode {
  const text = String(input ?? '');
  if (!text) return '\u00A0';
  if (!allowBasicBoldTags) {
    return renderStarBoldSegments(text, 'spec');
  }

  const tokenRegex = /(<b>[\s\S]*?<\/b>|<strong>[\s\S]*?<\/strong>|<br\s*\/?>)/gi;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(...renderStarBoldSegments(text.slice(lastIndex, match.index), `p-${idx}`));
    }
    const token = match[0];
    const lower = token.toLowerCase();
    if (lower.startsWith('<br')) {
      nodes.push(<br key={`br-${idx}`} />);
    } else {
      const inner = token.replace(/^<\/?(?:b|strong)>/i, '').replace(/<\/(?:b|strong)>$/i, '');
      nodes.push(<strong key={`s-${idx}`}>{renderStarBoldSegments(inner, `sb-${idx}`)}</strong>);
    }
    lastIndex = match.index + token.length;
    idx += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(...renderStarBoldSegments(text.slice(lastIndex), `tail-${idx}`));
  }

  return nodes.length > 0 ? nodes : '\u00A0';
}

export default function QuotationPreview() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [data, setData] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportingPdf, setExportingPdf] = useState(false);

  const canWrite = canWriteQuotations();
  const canManageAll = canManageAllQuotations();
  const currentUser = getUser();
  const currentUserId = Number(currentUser.id || currentUser.userId || 0);
  const currentUsername = String(currentUser.username || '').trim().toLowerCase();
  const currentFullName = String(currentUser.full_name || localStorage.getItem('user_name') || '').trim().toLowerCase();

  useEffect(() => {
    setLoadError(null);
    if (id && id !== 'preview') {
      window.electron?.getQuotation?.(Number(id))
        .then((q: any) => setData(q))
        .catch((err: any) => setLoadError(err?.message || 'Unable to load quotation preview.'));
    } else {
      const raw = sessionStorage.getItem('quotation_preview');
      if (raw) {
        setData(JSON.parse(raw));
      } else {
        setLoadError('No preview draft found.');
      }
    }
  }, [id]);

  const items = useMemo(() => data?.items || data?.quotation_items || [], [data]);
  const displaySettings = useMemo(
    () => normalizeQuotationDisplaySettings(data?.displaySettings ?? data?.display_settings),
    [data]
  );

  const totals = useMemo(() => {
    if (!data) {
      return calculateQuotationTotals({ items: [] });
    }
    return calculateQuotationTotals({
      items,
      fittingCharge: data.fittingCharge ?? data.fitting_charge ?? 0,
      deliveryCharge: data.deliveryCharge ?? data.delivery_charge ?? 0,
      discountType: data.discountType ?? data.discount_type ?? 'fixed',
      discountValue: data.discountValue ?? data.discount_value ?? data.discount ?? 0,
      advanceType: data.advanceType ?? data.advance_type ?? 'percent',
      advanceValue: data.advanceValue ?? data.advance_value ?? 80,
    });
  }, [data, items]);

  if (loadError) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', alignItems: 'center', justifyContent: 'center', height: '100vh', color: '#475569' }}>
        <p>{loadError}</p>
        <button className="quot-btn-secondary" onClick={() => navigate('/quotations')}>Back to Quotations</button>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: '#888' }}>
        Loading preview...
      </div>
    );
  }

  const baseTerms: string[] = Array.isArray(data.terms) ? data.terms : (Array.isArray(data.terms_json) ? data.terms_json : []);
  const effectiveTerms = [...baseTerms];
  if (displaySettings.showAdvance && totals.advanceRequired > 0) {
    const advLabel = totals.advanceType === 'percent'
      ? `${totals.advanceValue}% (${Math.round(totals.advanceRequired).toLocaleString()} BDT)`
      : `${Math.round(totals.advanceRequired).toLocaleString()} BDT`;
    effectiveTerms.push(
      `<b>Required Advance Payment:</b> A required advance payment of ${advLabel} must be paid to confirm this quotation and initiate the order.`
    );
  }

  const canEditThisQuotation = Boolean(id && id !== 'preview' && canWrite && (
    canManageAll ||
    (Number(data.created_by_user_id || 0) > 0 && Number(data.created_by_user_id) === currentUserId) ||
    (String(data.prepared_by || '').trim().toLowerCase() === currentUsername) ||
    (String(data.prepared_by || '').trim().toLowerCase() === currentFullName)
  ));

  const formatDate = (d?: string) => {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '.');
  };
  const quotationPageSize = getPrintPageSize('quotation');

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      const payload = id && id !== 'preview' ? { id: Number(id) } : { quotation: data };
      const res = await window.electron?.quotationExportPdf?.(payload);
      if (res?.success) {
        showToast('Official quotation PDF exported.', 'success');
      }
    } catch (e: any) {
      showToast(e?.message || 'Unable to export quotation PDF.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div className={`quot-preview-page print-size-${quotationPageSize.toLowerCase()}`} style={{ background: '#e5e7eb', minHeight: '100vh', padding: '1.5rem' }}>
      <style>{`
        @media print {
          @page { size: ${quotationPageSize}; margin: ${quotationPageSize === 'A5' ? '7mm' : '10mm'}; }
        }
      `}</style>
      <div className="quot-preview-topbar">
        <button className="quot-btn-secondary" onClick={() => navigate('/quotations')}>
          <ArrowLeft size={16} /> Back to List
        </button>
        <div style={{ display: 'flex', gap: '0.75rem' }}>
          {canEditThisQuotation && (
            <button className="quot-btn-secondary" onClick={() => navigate(`/quotations/edit/${id}`)}>
              <Edit2 size={15} /> Edit
            </button>
          )}
          <button className="quot-btn-secondary" onClick={handleExportPdf} disabled={exportingPdf}>
            <Download size={15} /> {exportingPdf ? 'Exporting...' : 'Download PDF'}
          </button>
          <button className="quot-btn-primary" onClick={() => window.print()}>
            <Printer size={16} /> Print
          </button>
        </div>
      </div>

      {/* ══ PAGE 1 ══ */}
      <div className="quot-sheet" id="quot-page-1">
        <div className="qs-header">
          <div className="qs-logo-area">
            <img src={logoBlack} alt="Leading Edge" style={{ maxHeight: '13mm', width: 'auto', display: 'block' }} />
          </div>

          <div className="qs-title-area">
            <span className="qs-title">QUOTATION</span>
            <table className="qs-meta-table">
              <tbody>
                <tr>
                  <td>QUOTE</td>
                  <td>{data.quoteNumber || data.quote_number || 'PREVIEW'}</td>
                </tr>
                <tr>
                  <td>DATE</td>
                  <td>{formatDate(data.quoteDate || data.quote_date)}</td>
                </tr>
                <tr>
                  <td>VALID UNTIL</td>
                  <td>{formatDate(data.validUntil || data.valid_until)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="qs-customer-block">
          <div className="qs-cust-col">
            <div className="qs-cust-header">CUSTOMER INFO</div>
            <div className="qs-cust-body">
              {(data.companyName || data.company_name) && <div>Company Name: <strong>{data.companyName || data.company_name}</strong></div>}
              <div>Name: <strong>{data.customerName || data.customer_name || 'N/A'}</strong></div>
              <div>Address: {data.customerAddress || data.customer_address || 'N/A'}</div>
              <div>Mobile: <strong>{data.customerMobile || data.customer_mobile || 'N/A'}</strong></div>
              <div>Email: {data.customerEmail || data.customer_email || 'N/A'}</div>
            </div>
          </div>
          <div className="qs-concern-col">
            <div className="qs-concern-header">CONCERNED PERSON</div>
            <div className="qs-concern-body" style={{ textAlign: 'right' }}>
              <div><strong>{data.concernedName || data.concerned_name || 'Sales Consultant'}</strong></div>
              <div>{data.concernedPhone || data.concerned_phone}</div>
              <div>{data.concernedEmail || data.concerned_email}</div>
            </div>
          </div>
        </div>

        <table className="qs-product-table">
          <thead>
            <tr>
              <th style={{ width: '6mm' }}>SL</th>
              <th style={{ width: '32mm' }}>Picture</th>
              <th>Specification</th>
              {displaySettings.showUnit && <th style={{ width: '13mm' }}>Unit</th>}
              {displaySettings.showQty && <th style={{ width: '13mm' }}>Quantity</th>}
              {displaySettings.showRate && <th style={{ width: '16mm' }}>Rate</th>}
              {displaySettings.showAmount && <th style={{ width: '18mm' }}>Amount</th>}
            </tr>
          </thead>
          <tbody>
            {items.map((item: any, idx: number) => {
              const imgSrc = item.imagePreview || resolveImageSrc(item.image_path);
              const qty = Number(item.quantity || item.qty || 0);
              const rate = Number(item.rate || 0);
              const amt = qty * rate;
              return (
                <tr key={idx} style={{ height: '30mm' }}>
                  <td className="sl-cell">{item.sl_no || idx + 1}</td>
                  <td className="pic-cell">{imgSrc ? <img src={imgSrc} alt="" /> : null}</td>
                  <td className="spec-cell">
                    {item.item_name && <div style={{ marginBottom: '2px' }}><strong>{item.item_name}</strong></div>}
                    {(item.specification || '').split('\n').map((line: string, li: number) => (
                      <div key={li}>{renderBold(line, false)}</div>
                    ))}
                  </td>
                  {displaySettings.showUnit && <td>{item.unit || 'pcs'}</td>}
                  {displaySettings.showQty && <td>{qty || ''}</td>}
                  {displaySettings.showRate && <td>{rate ? rate.toLocaleString() : '0'}</td>}
                  {displaySettings.showAmount && <td>{amt ? amt.toLocaleString() : '0'}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>

        <table className="qs-summary-table">
          <tbody>
            {displaySettings.showSubtotal && (
              <tr>
                <td style={{ border: 'none', flex: 1 }}></td>
                <td className="label-cell">Subtotal</td>
                <td className="value-cell">{totals.subtotal.toLocaleString()}</td>
              </tr>
            )}
            {displaySettings.showFitting && (
              <tr>
                <td style={{ border: 'none' }}></td>
                <td className="label-cell">Fitting charge</td>
                <td className="value-cell">{totals.fittingCharge.toLocaleString()}</td>
              </tr>
            )}
            {displaySettings.showDelivery && (
              <tr>
                <td style={{ border: 'none' }}></td>
                <td className="label-cell">Delivery charge</td>
                <td className="value-cell">{totals.deliveryCharge.toLocaleString()}</td>
              </tr>
            )}
            {displaySettings.showDiscount && (
              <tr>
                <td style={{ border: 'none' }}></td>
                <td className="label-cell">
                  Discount{totals.discountType === 'percent' && totals.discountValue > 0 ? ` (${totals.discountValue}%)` : ''}
                </td>
                <td className="value-cell">-{totals.discountDeducted.toLocaleString()}</td>
              </tr>
            )}
            {displaySettings.showGrandTotal && (
              <tr className="qs-total-row">
                <td style={{ border: 'none' }}></td>
                <td className="label-cell">Total Cost</td>
                <td className="value-cell">{totals.grandTotal.toLocaleString()}</td>
              </tr>
            )}
          </tbody>
        </table>

        <div className="qs-total-words">
          <strong>Total (In Word):</strong> {totals.totalInWords}
        </div>
        {displaySettings.showAdvance && (
          <div className="qs-advance-box">
            <strong>Advance Payment Required:</strong>{' '}
            {totals.advanceType === 'percent'
              ? `${totals.advanceValue}% (${Math.round(totals.advanceRequired).toLocaleString()} BDT)`
              : `${Math.round(totals.advanceRequired).toLocaleString()} BDT`}
          </div>
        )}

        <div className="qs-page-num">Page 1 of 2</div>
      </div>

      {/* ══ PAGE 2 (Terms) ══ */}
      <div className="quot-sheet" id="quot-page-2" style={{ marginTop: '1rem', pageBreakBefore: 'always' }}>
        <div className="qs-terms-section">
          <div className="qs-terms-title">Terms &amp; Condition:</div>
          <ol className="qs-terms-list">
            {effectiveTerms.map((t: string, i: number) => (
              <li key={i}>{renderBold(t)}</li>
            ))}
          </ol>
        </div>

        <div className="qs-prepared-by">
          <div className="qs-pb-label">Prepared by</div>
          <div className="qs-pb-name">{data.preparedBy || data.prepared_by}</div>
          <div style={{ fontSize: '8pt' }}>{data.preparedByRole || data.prepared_by_role}</div>
        </div>

        <div className="qs-electronic-note">
          *THIS QUOTATION HAS BEEN ELECTRONICALLY GENERATED AND DOES NOT REQUIRE A SIGNATURE FOR AUTHENTICATION
        </div>

        <div className="qs-footer">
          &copy; <strong>LEADING EDGE</strong> | 78/1 Amtoli Chairman Bari Road, Mohakhali, Dhaka-1212. 01959 902 550-55. sales@leadingedge.com.bd<br />
          For Web: www.leadingedge.com.bd
        </div>

        <div className="qs-page-num">Page 2 of 2</div>
      </div>
    </div>
  );
}
