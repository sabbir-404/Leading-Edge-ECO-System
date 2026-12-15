import { useState, useEffect, useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import DashboardLayout from '../../components/DashboardLayout';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Trash2, Search, X, Eye, Save, Upload, ArrowUp, ArrowDown, PackagePlus } from 'lucide-react';
import { useToast } from '../../context/ToastContext';
import { resolveImageSrc } from '../../utils/imageSrc';
import { canEditQuotationCharges, canWriteQuotations, getUser } from '../../utils/permissions';
import {
  calculateQuotationTotals,
  computeValidDaysBetween,
  computeValidUntilDate,
  DEFAULT_QUOTATION_DISPLAY_SETTINGS,
  DEFAULT_QUOTATION_TERMS,
  normalizeQuotationDisplaySettings,
  type DiscountOrAdvanceType,
  type QuotationDisplaySettings,
} from '../../utils/quotationMath';
import './Quotation.css';

interface QuoteItem {
  id: string;
  productId?: number | null;
  productSource?: string | null;
  itemName: string;
  imagePath: string;
  imagePreview: string;
  specification: string;
  unit: string;
  quantity: number;
  rate: number;
}

const createEmptyItem = (): QuoteItem => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  productId: null,
  productSource: 'custom',
  itemName: '',
  imagePath: '',
  imagePreview: '',
  specification: '',
  unit: 'pcs',
  quantity: 1,
  rate: 0,
});

export default function QuotationCreate() {
  const navigate = useNavigate();
  const { id: editIdParam } = useParams<{ id?: string }>();
  const editId = editIdParam ? Number(editIdParam) : null;
  const isEditing = Boolean(editId && Number.isInteger(editId) && editId > 0);
  const { showToast } = useToast();

  const canWrite = canWriteQuotations();
  const canEditCharges = canEditQuotationCharges();
  const currentUser = getUser();

  const [loadingRecord, setLoadingRecord] = useState(Boolean(isEditing));
  const [quoteNumber, setQuoteNumber] = useState('');
  const [quoteDate, setQuoteDate] = useState(new Date().toISOString().split('T')[0]);
  const [validDays, setValidDays] = useState(5);
  const [validUntil, setValidUntil] = useState(() => computeValidUntilDate(new Date().toISOString().split('T')[0], 5));

  // Customer
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerSuggestions, setCustomerSuggestions] = useState<any[]>([]);
  const [showCustomerSuggestions, setShowCustomerSuggestions] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerAddress, setCustomerAddress] = useState('N/A');
  const [customerMobile, setCustomerMobile] = useState('');
  const [customerEmail, setCustomerEmail] = useState('N/A');

  // Concerned Person
  const [concernedName, setConcernedName] = useState(() => currentUser.full_name || localStorage.getItem('user_name') || currentUser.username || 'Sales Consultant');
  const [concernedPhone, setConcernedPhone] = useState(() => currentUser.phone || '+880 1959 902 550');
  const [concernedEmail, setConcernedEmail] = useState(() => currentUser.email || 'sales@leadingedge.com.bd');

  // Catalog Search
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogResults, setCatalogResults] = useState<any[]>([]);
  const [showCatalogDropdown, setShowCatalogDropdown] = useState(false);

  // Items
  const [items, setItems] = useState<QuoteItem[]>(() => [createEmptyItem(), createEmptyItem()]);

  // Charges & Advance
  const [fittingCharge, setFittingCharge] = useState(0);
  const [deliveryCharge, setDeliveryCharge] = useState(0);
  const [discountType, setDiscountType] = useState<DiscountOrAdvanceType>('fixed');
  const [discountValue, setDiscountValue] = useState(0);
  const [advanceType, setAdvanceType] = useState<DiscountOrAdvanceType>('percent');
  const [advanceValue, setAdvanceValue] = useState(80);

  // Visibility Toggles (Portal parity)
  const [displaySettings, setDisplaySettings] = useState<QuotationDisplaySettings>(DEFAULT_QUOTATION_DISPLAY_SETTINGS);

  // Notes & Terms
  const [notes, setNotes] = useState('');
  const [terms, setTerms] = useState<string[]>(DEFAULT_QUOTATION_TERMS);

  const preparedBy = currentUser.full_name || localStorage.getItem('user_name') || currentUser.username || 'Staff';
  const preparedByRole = currentUser.role || localStorage.getItem('user_role') || '';

  const [saving, setSaving] = useState(false);

  // Load existing quotation in edit mode
  useEffect(() => {
    if (!isEditing || !editId) return;
    let active = true;
    setLoadingRecord(true);
    window.electron?.getQuotation?.(editId)
      .then((q: any) => {
        if (!active || !q) return;
        const qDate = q.quote_date ? String(q.quote_date).slice(0, 10) : new Date().toISOString().split('T')[0];
        const vUntil = q.valid_until ? String(q.valid_until).slice(0, 10) : computeValidUntilDate(qDate, 5);
        setQuoteNumber(q.quote_number || '');
        setQuoteDate(qDate);
        setValidUntil(vUntil);
        setValidDays(Number(q.valid_days || 0) || computeValidDaysBetween(qDate, vUntil, 5));
        setCustomerId(q.customer_id ?? null);
        setCompanyName(q.company_name || '');
        setCustomerName(q.customer_name || '');
        setCustomerAddress(q.customer_address || 'N/A');
        setCustomerMobile(q.customer_mobile || '');
        setCustomerEmail(q.customer_email || 'N/A');
        setConcernedName(q.concerned_name || preparedBy);
        setConcernedPhone(q.concerned_phone || '+880 1959 902 550');
        setConcernedEmail(q.concerned_email || 'sales@leadingedge.com.bd');
        setFittingCharge(Number(q.fitting_charge || 0));
        setDeliveryCharge(Number(q.delivery_charge || 0));
        setDiscountType(q.discount_type === 'percent' ? 'percent' : 'fixed');
        setDiscountValue(Number(q.discount_value ?? q.discount ?? 0));
        setAdvanceType(q.advance_type === 'fixed' ? 'fixed' : 'percent');
        setAdvanceValue(Number(q.advance_value ?? 80));
        setDisplaySettings(normalizeQuotationDisplaySettings(q.display_settings));
        setNotes(q.notes || '');
        setTerms(Array.isArray(q.terms_json) && q.terms_json.length > 0 ? q.terms_json : DEFAULT_QUOTATION_TERMS);
        const loadedItems: QuoteItem[] = Array.isArray(q.items) && q.items.length > 0
          ? q.items.map((it: any, idx: number) => ({
            id: `loaded-${it.id || idx}-${Date.now()}`,
            productId: it.product_id ?? null,
            productSource: it.product_source ?? 'custom',
            itemName: it.item_name || '',
            imagePath: it.image_path || '',
            imagePreview: it.image_path ? resolveImageSrc(it.image_path) : '',
            specification: it.specification || '',
            unit: it.unit || 'pcs',
            quantity: Number(it.quantity ?? 1) || 1,
            rate: Number(it.rate ?? 0) || 0,
          }))
          : [createEmptyItem()];
        setItems(loadedItems);
      })
      .catch((err: any) => {
        showToast(err?.message || 'Unable to load quotation for editing.', 'error');
        navigate('/quotations');
      })
      .finally(() => {
        if (active) setLoadingRecord(false);
      });
    return () => { active = false; };
  }, [isEditing, editId]);

  // Customer search
  useEffect(() => {
    if (!customerSearch.trim()) {
      setCustomerSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const results = await window.electron?.searchBillingCustomers?.(customerSearch);
        setCustomerSuggestions(results || []);
        setShowCustomerSuggestions(true);
      } catch { }
    }, 250);
    return () => clearTimeout(timer);
  }, [customerSearch]);

  // Unified catalog search (Showroom + MAKE)
  useEffect(() => {
    const q = catalogSearch.trim();
    if (q.length < 2) {
      setCatalogResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const results = await window.electron?.quotationSearchCatalog?.(q);
        setCatalogResults(Array.isArray(results) ? results : []);
        setShowCatalogDropdown(true);
      } catch {
        setCatalogResults([]);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [catalogSearch]);

  const selectCustomer = (c: any) => {
    setCustomerId(c.id ?? null);
    setCompanyName(c.company || '');
    setCustomerName(c.name || '');
    setCustomerMobile(c.phone || '');
    setCustomerEmail(c.email || 'N/A');
    setCustomerAddress(c.address || 'N/A');
    setCustomerSearch(c.name || '');
    setShowCustomerSuggestions(false);
  };

  const addCatalogProduct = (prod: any) => {
    const newRow: QuoteItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      productId: prod.id ?? null,
      productSource: prod.source || 'make',
      itemName: prod.name || '',
      imagePath: prod.image_path || '',
      imagePreview: prod.image_path ? resolveImageSrc(prod.image_path) : '',
      specification: prod.specification || '',
      unit: prod.unit || 'pcs',
      quantity: 1,
      rate: Number(prod.rate || 0) || 0,
    };
    setItems((prev) => {
      const hasOnlyPristineBlank = prev.length === 1 && !prev[0].itemName && !prev[0].specification && !prev[0].rate && !prev[0].imagePath;
      return hasOnlyPristineBlank ? [newRow] : [...prev, newRow];
    });
    setCatalogSearch('');
    setShowCatalogDropdown(false);
  };

  const handleQuoteDateChange = (nextDate: string) => {
    setQuoteDate(nextDate);
    setValidUntil(computeValidUntilDate(nextDate, validDays));
  };

  const handleValidDaysChange = (nextDays: number) => {
    const clean = Math.max(1, Math.trunc(nextDays || 1));
    setValidDays(clean);
    setValidUntil(computeValidUntilDate(quoteDate, clean));
  };

  const addItem = () => setItems((prev) => [...prev, createEmptyItem()]);

  const removeItem = (id: string) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((i) => i.id !== id));
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    setItems((prev) => {
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  const updateItem = (id: string, field: keyof QuoteItem, value: any) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, [field]: value } : i)));
  };

  const handleImagePick = async (id: string) => {
    try {
      const result = (await window.electron.pickImage()) as any;
      const pickedPath = typeof result === 'string' ? result : result?.path;
      if (pickedPath) {
        updateItem(id, 'imagePath', pickedPath);
        updateItem(id, 'imagePreview', typeof result === 'object' && result?.dataUrl ? result.dataUrl : resolveImageSrc(pickedPath));
      }
    } catch { }
  };

  const toggleDisplayFlag = (flag: keyof QuotationDisplaySettings) => {
    setDisplaySettings((prev) => ({ ...prev, [flag]: !prev[flag] }));
  };

  const totals = useMemo(
    () =>
      calculateQuotationTotals({
        items,
        fittingCharge,
        deliveryCharge,
        discountType,
        discountValue,
        advanceType,
        advanceValue,
      }),
    [items, fittingCharge, deliveryCharge, discountType, discountValue, advanceType, advanceValue]
  );

  const updateTerm = (idx: number, val: string) => {
    setTerms((prev) => prev.map((t, i) => (i === idx ? val : t)));
  };
  const addTerm = () => setTerms((prev) => [...prev, '']);
  const removeTerm = (idx: number) => setTerms((prev) => prev.filter((_, i) => i !== idx));
  const resetTerms = () => setTerms(DEFAULT_QUOTATION_TERMS);

  const buildPayload = () => ({
    ...(isEditing && editId ? { id: editId } : {}),
    quoteNumber,
    quoteDate,
    validDays,
    validUntil,
    customerId,
    companyName,
    customerName,
    customerAddress,
    customerMobile,
    customerEmail,
    concernedName,
    concernedPhone,
    concernedEmail,
    fittingCharge: totals.fittingCharge,
    deliveryCharge: totals.deliveryCharge,
    discountType: totals.discountType,
    discountValue: totals.discountValue,
    discount: totals.discountDeducted,
    advanceType: totals.advanceType,
    advanceValue: totals.advanceValue,
    grandTotal: totals.grandTotal,
    displaySettings,
    notes,
    termsJson: terms,
    items: items.map((item, i) => ({
      sl_no: i + 1,
      product_id: item.productId ?? null,
      product_source: item.productSource ?? 'custom',
      item_name: item.itemName,
      image_path: item.imagePath,
      specification: item.specification,
      unit: item.unit,
      quantity: item.quantity,
      rate: item.rate,
    })),
  });

  const handleSave = async () => {
    if (!canWrite) {
      showToast('Your account is read-only and cannot save quotations.', 'error');
      return;
    }
    if (!customerName.trim()) {
      showToast('Customer Name is required before saving.', 'error');
      return;
    }
    const hasContentItem = items.some(
      (i) => i.itemName.trim() || i.specification.trim() || Number(i.rate) > 0
    );
    if (!hasContentItem) {
      showToast('Please add at least one product or specification row.', 'error');
      return;
    }

    setSaving(true);
    try {
      const payload = buildPayload();
      if (isEditing) {
        const res = await window.electron?.updateQuotation?.(payload);
        if (res?.id) {
          showToast('Quotation updated.', 'success');
          navigate(`/quotations/preview/${res.id}`);
        }
      } else {
        const res = await window.electron?.createQuotation?.(payload);
        if (res?.id) {
          showToast(`Saved quotation ${res.quoteNumber || ''}`.trim(), 'success');
          navigate(`/quotations/preview/${res.id}`);
        }
      }
    } catch (e: any) {
      showToast(e?.message || 'Unable to save quotation right now.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = () => {
    const data = {
      quoteNumber: quoteNumber || 'PREVIEW',
      quoteDate,
      validDays,
      validUntil,
      companyName,
      customerName,
      customerAddress,
      customerMobile,
      customerEmail,
      concernedName,
      concernedPhone,
      concernedEmail,
      fittingCharge: totals.fittingCharge,
      deliveryCharge: totals.deliveryCharge,
      discountType: totals.discountType,
      discountValue: totals.discountValue,
      discount: totals.discountDeducted,
      advanceType: totals.advanceType,
      advanceValue: totals.advanceValue,
      advanceRequired: totals.advanceRequired,
      grandTotal: totals.grandTotal,
      displaySettings,
      preparedBy,
      preparedByRole,
      terms,
      items: items.map((item, i) => ({
        sl_no: i + 1,
        item_name: item.itemName,
        image_path: item.imagePath,
        imagePreview: item.imagePreview,
        specification: item.specification,
        unit: item.unit,
        quantity: item.quantity,
        rate: item.rate,
      })),
    };
    sessionStorage.setItem('quotation_preview', JSON.stringify(data));
    navigate('/quotations/preview');
  };

  if (loadingRecord) {
    return (
      <DashboardLayout title="Loading Quotation">
        <div style={{ padding: '4rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading quotation details...</div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title={isEditing ? `Edit Quotation ${quoteNumber}` : 'New Quotation'}>
      <div className="quot-page">
        <div className="quot-topbar">
          <h1 className="quot-page-title">
            {isEditing ? `Modify Quotation ${quoteNumber || `#${editId}`}` : 'Create Quotation'}
          </h1>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            {isEditing && (
              <button className="quot-btn-secondary" onClick={() => navigate('/quotations/create')}>
                <Plus size={16} /> Fresh Quote
              </button>
            )}
            <button className="quot-btn-secondary" onClick={() => navigate('/quotations')}>Cancel</button>
            <button className="quot-btn-secondary" onClick={handlePreview}><Eye size={16} /> Preview</button>
            <button className="quot-btn-primary" onClick={handleSave} disabled={saving || !canWrite}>
              <Save size={16} /> {saving ? 'Saving...' : isEditing ? 'Update Quotation' : 'Save Quotation'}
            </button>
          </div>
        </div>

        <div className="quot-form">
          <div className="quot-card">
            <h3 className="quot-section-title">Quotation Details</h3>
            <div className="quot-grid-3">
              <div className="quot-field">
                <label>Date</label>
                <input type="date" value={quoteDate} onChange={(e) => handleQuoteDateChange(e.target.value)} />
              </div>
              <div className="quot-field">
                <label>Valid For (Days)</label>
                <input type="number" min={1} value={validDays} onChange={(e) => handleValidDaysChange(Number(e.target.value))} />
              </div>
              <div className="quot-field">
                <label>Valid Until</label>
                <input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="quot-two-col">
            <div className="quot-card">
              <h3 className="quot-section-title">Customer Info</h3>
              <div className="quot-field" style={{ position: 'relative' }}>
                <label>Search Customer</label>
                <div style={{ position: 'relative' }}>
                  <Search size={16} className="quot-search-icon" />
                  <input
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    placeholder="Type customer name or phone..."
                    onFocus={() => customerSuggestions.length && setShowCustomerSuggestions(true)}
                  />
                </div>
                {showCustomerSuggestions && customerSuggestions.length > 0 && (
                  <div className="quot-suggestions">
                    {customerSuggestions.map((c) => (
                      <div key={c.id || c.phone} className="quot-suggestion-item" onClick={() => selectCustomer(c)}>
                        <strong>{c.name}</strong>
                        {c.phone && <span> · {c.phone}</span>}
                      </div>
                    ))}
                    <div className="quot-suggestion-close" onClick={() => setShowCustomerSuggestions(false)}>Close</div>
                  </div>
                )}
              </div>
              <div className="quot-field">
                <label>Company Name</label>
                <input value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Company name (optional)" />
              </div>
              <div className="quot-field">
                <label>Customer Name *</label>
                <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Contact full name" />
              </div>
              <div className="quot-field">
                <label>Address</label>
                <input value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} placeholder="N/A" />
              </div>
              <div className="quot-field">
                <label>Mobile</label>
                <input value={customerMobile} onChange={(e) => setCustomerMobile(e.target.value)} placeholder="Phone number" />
              </div>
              <div className="quot-field">
                <label>Email</label>
                <input value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} placeholder="N/A" />
              </div>
            </div>

            <div className="quot-card">
              <h3 className="quot-section-title">Concerned Person &amp; Metadata</h3>
              <div className="quot-field">
                <label>Representative Name</label>
                <input value={concernedName} onChange={(e) => setConcernedName(e.target.value)} placeholder="Staff name" />
              </div>
              <div className="quot-field">
                <label>Representative Phone</label>
                <input value={concernedPhone} onChange={(e) => setConcernedPhone(e.target.value)} />
              </div>
              <div className="quot-field">
                <label>Representative Email</label>
                <input value={concernedEmail} onChange={(e) => setConcernedEmail(e.target.value)} />
              </div>
              <div className="quot-field">
                <label>Prepared By</label>
                <input value={preparedBy} disabled style={{ opacity: 0.65 }} />
              </div>
              <div className="quot-field">
                <label>Prepared By Role</label>
                <input value={preparedByRole} disabled style={{ opacity: 0.65 }} />
              </div>
              <div className="quot-field" style={{ marginBottom: 0 }}>
                <label>Internal Notes</label>
                <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional internal remark" />
              </div>
            </div>
          </div>

          <div className="quot-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <h3 className="quot-section-title" style={{ margin: 0 }}>Quotation Items Builder</h3>
              <button className="quot-btn-secondary" onClick={addItem} type="button">
                <Plus size={16} /> Add Custom Empty Row
              </button>
            </div>

            <div className="quot-catalog-bar">
              <div className="quot-field quot-catalog-picker" style={{ marginBottom: 0 }}>
                <div style={{ position: 'relative' }}>
                  <Search size={16} className="quot-search-icon" />
                  <input
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    onFocus={() => catalogResults.length > 0 && setShowCatalogDropdown(true)}
                    placeholder="Add product from Showroom / MAKE catalog (type name or SKU)..."
                  />
                </div>
                {showCatalogDropdown && catalogResults.length > 0 && (
                  <div className="quot-suggestions">
                    {catalogResults.map((p) => (
                      <div
                        key={`${p.source}-${p.id}`}
                        className="quot-suggestion-item"
                        onClick={() => addCatalogProduct(p)}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}
                      >
                        <div>
                          <strong>{p.name}</strong>
                          {p.sku && <span style={{ opacity: 0.7 }}> ({p.sku})</span>}
                          <span style={{ marginLeft: 8, fontSize: '0.72rem', opacity: 0.65 }}>
                            [{p.source === 'make' ? 'MAKE' : 'Showroom'}]
                          </span>
                        </div>
                        <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                          <PackagePlus size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                          ৳{(Number(p.rate) || 0).toLocaleString()}
                        </span>
                      </div>
                    ))}
                    <div className="quot-suggestion-close" onClick={() => setShowCatalogDropdown(false)}>Close</div>
                  </div>
                )}
              </div>
            </div>

            <div className="quot-items-table">
              <div className="quot-item-header">
                <span style={{ width: 42 }}>Order</span>
                <span style={{ width: 120 }}>Picture</span>
                <span style={{ flex: 1 }}>Item &amp; Specification</span>
                {displaySettings.showUnit && <span style={{ width: 72 }}>Unit</span>}
                {displaySettings.showQty && <span style={{ width: 72 }}>Qty</span>}
                {displaySettings.showRate && <span style={{ width: 92 }}>Rate (৳)</span>}
                {displaySettings.showAmount && <span style={{ width: 92 }}>Amount (৳)</span>}
                <span style={{ width: 36 }}></span>
              </div>

              <AnimatePresence>
                {items.map((item, idx) => (
                  <motion.div
                    key={item.id}
                    className="quot-item-row"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.18 }}
                  >
                    <div className="quot-reorder-col" style={{ width: 42 }}>
                      <span className="quot-sl" style={{ width: 'auto' }}>{idx + 1}</span>
                      <button type="button" className="quot-mini-btn" disabled={idx === 0} onClick={() => moveItem(idx, -1)} title="Move Up">
                        <ArrowUp size={11} />
                      </button>
                      <button type="button" className="quot-mini-btn" disabled={idx === items.length - 1} onClick={() => moveItem(idx, 1)} title="Move Down">
                        <ArrowDown size={11} />
                      </button>
                    </div>

                    <div className="quot-img-cell">
                      {item.imagePreview ? (
                        <div className="quot-img-preview" onClick={() => handleImagePick(item.id)}>
                          <img src={item.imagePreview} alt="" />
                        </div>
                      ) : (
                        <button type="button" className="quot-img-placeholder" onClick={() => handleImagePick(item.id)}>
                          <Upload size={18} />
                          <span>Add Image</span>
                        </button>
                      )}
                    </div>

                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                      <input
                        type="text"
                        value={item.itemName}
                        onChange={(e) => updateItem(item.id, 'itemName', e.target.value)}
                        placeholder="Item Name (e.g. Executive Workstation Desk)"
                        style={{
                          padding: '0.45rem 0.65rem',
                          borderRadius: 8,
                          border: '1px solid var(--border-color)',
                          background: 'var(--input-bg)',
                          color: 'var(--text-primary)',
                          fontWeight: 600,
                          fontSize: '0.86rem',
                        }}
                      />
                      <textarea
                        className="quot-spec-input"
                        value={item.specification}
                        onChange={(e) => updateItem(item.id, 'specification', e.target.value)}
                        placeholder={'Model No: \nMaterial: \nColor: \nDimensions: '}
                        rows={4}
                      />
                    </div>

                    {displaySettings.showUnit && (
                      <select className="quot-select" value={item.unit} onChange={(e) => updateItem(item.id, 'unit', e.target.value)}>
                        {['pcs', 'set', 'pair', 'meter', 'sqft', 'kg', 'unit'].map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                    )}

                    {displaySettings.showQty && (
                      <input
                        type="number"
                        min={1}
                        className="quot-num-input"
                        value={item.quantity}
                        onChange={(e) => updateItem(item.id, 'quantity', parseFloat(e.target.value) || 0)}
                      />
                    )}

                    {displaySettings.showRate && (
                      <input
                        type="number"
                        min={0}
                        className="quot-num-input"
                        value={item.rate}
                        onChange={(e) => updateItem(item.id, 'rate', parseFloat(e.target.value) || 0)}
                      />
                    )}

                    {displaySettings.showAmount && (
                      <span className="quot-amount">{(item.quantity * item.rate).toLocaleString()}</span>
                    )}

                    <button type="button" className="quot-remove-btn" onClick={() => removeItem(item.id)} title="Remove row">
                      <Trash2 size={15} />
                    </button>
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>

            <div className="quot-two-col" style={{ marginTop: '1.25rem' }}>
              <div>
                <div className="quot-vis-box">
                  <div className="quot-vis-title">Summary Rows Visibility</div>
                  <div className="quot-vis-grid">
                    {[
                      ['showSubtotal', 'Subtotal'],
                      ['showFitting', 'Fitting Charge'],
                      ['showDelivery', 'Delivery Charge'],
                      ['showDiscount', 'Discount'],
                      ['showGrandTotal', 'Grand Total'],
                      ['showAdvance', 'Required Advance'],
                    ].map(([key, label]) => (
                      <label key={key} className="quot-vis-check">
                        <input
                          type="checkbox"
                          checked={displaySettings[key as keyof QuotationDisplaySettings]}
                          onChange={() => toggleDisplayFlag(key as keyof QuotationDisplaySettings)}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="quot-vis-box">
                  <div className="quot-vis-title">Product Columns Visibility</div>
                  <div className="quot-vis-grid">
                    {[
                      ['showUnit', 'Unit'],
                      ['showQty', 'Quantity'],
                      ['showRate', 'Rate'],
                      ['showAmount', 'Amount'],
                    ].map(([key, label]) => (
                      <label key={key} className="quot-vis-check">
                        <input
                          type="checkbox"
                          checked={displaySettings[key as keyof QuotationDisplaySettings]}
                          onChange={() => toggleDisplayFlag(key as keyof QuotationDisplaySettings)}
                        />
                        <span>Show {label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="quot-totals" style={{ marginTop: 0, width: '100%', marginLeft: 0 }}>
                <div className="quot-total-row">
                  <label>Subtotal</label>
                  <span style={{ fontWeight: 700 }}>৳ {totals.subtotal.toLocaleString()}</span>
                </div>
                <div className="quot-total-row">
                  <label>Fitting Charge (৳)</label>
                  <input
                    type="number"
                    min={0}
                    disabled={!canEditCharges}
                    value={fittingCharge}
                    onChange={(e) => setFittingCharge(parseFloat(e.target.value) || 0)}
                  />
                </div>
                <div className="quot-total-row">
                  <label>Delivery Charge (৳)</label>
                  <input
                    type="number"
                    min={0}
                    disabled={!canEditCharges}
                    value={deliveryCharge}
                    onChange={(e) => setDeliveryCharge(parseFloat(e.target.value) || 0)}
                  />
                </div>
                <div className="quot-total-row">
                  <label>Discount</label>
                  <div className="quot-charge-split">
                    <input
                      type="number"
                      min={0}
                      disabled={!canEditCharges}
                      value={discountValue}
                      onChange={(e) => setDiscountValue(parseFloat(e.target.value) || 0)}
                    />
                    <select
                      disabled={!canEditCharges}
                      value={discountType}
                      onChange={(e) => setDiscountType(e.target.value as DiscountOrAdvanceType)}
                    >
                      <option value="fixed">BDT</option>
                      <option value="percent">%</option>
                    </select>
                  </div>
                </div>
                <div className="quot-total-row">
                  <label>Advance Required</label>
                  <div className="quot-charge-split">
                    <input
                      type="number"
                      min={0}
                      disabled={!canEditCharges}
                      value={advanceValue}
                      onChange={(e) => setAdvanceValue(parseFloat(e.target.value) || 0)}
                    />
                    <select
                      disabled={!canEditCharges}
                      value={advanceType}
                      onChange={(e) => setAdvanceType(e.target.value as DiscountOrAdvanceType)}
                    >
                      <option value="percent">%</option>
                      <option value="fixed">BDT</option>
                    </select>
                  </div>
                </div>
                <div className="quot-total-row quot-grand-total">
                  <label>Total Cost</label>
                  <span>৳ {totals.grandTotal.toLocaleString()}</span>
                </div>
                <div className="quot-total-row" style={{ color: '#ef4444' }}>
                  <label style={{ color: '#ef4444' }}>Required Advance</label>
                  <span style={{ fontWeight: 700 }}>৳ {Math.round(totals.advanceRequired).toLocaleString()}</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '0.35rem' }}>
                  In Words: <strong>{totals.totalInWords}</strong>
                </div>
                {!canEditCharges && (
                  <p style={{ margin: '0.5rem 0 0', fontSize: '0.75rem', color: '#f59e0b' }}>
                    Charges, discounts, and advance rates are managed by an administrator for your group.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="quot-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <h3 className="quot-section-title" style={{ margin: 0 }}>Terms &amp; Conditions</h3>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" className="quot-btn-secondary" onClick={resetTerms}>Reset to Default</button>
                <button type="button" className="quot-btn-primary" onClick={addTerm}><Plus size={14} /> Add Term</button>
              </div>
            </div>
            <div className="quot-terms-list">
              {terms.map((term, idx) => (
                <div key={idx} className="quot-term-row">
                  <span className="quot-term-num">{idx + 1}.</span>
                  <textarea
                    className="quot-term-input"
                    value={term}
                    onChange={(e) => updateTerm(idx, e.target.value)}
                    rows={2}
                  />
                  <button type="button" className="quot-remove-btn" onClick={() => removeTerm(idx)}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
            <p className="quot-terms-hint">Basic &lt;b&gt;bold&lt;/b&gt; emphasis is supported cleanly in quotation terms.</p>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}
