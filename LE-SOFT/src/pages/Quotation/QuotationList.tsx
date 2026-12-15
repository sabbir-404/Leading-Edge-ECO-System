import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import DashboardLayout from '../../components/DashboardLayout';
import { motion } from 'framer-motion';
import { Plus, Eye, Trash2, FileText, Edit2, Copy, Download, Search } from 'lucide-react';
import { useAutoRefresh } from '../../hooks/useAutoRefresh';
import { useToast } from '../../context/ToastContext';
import { canDeleteQuotation, canManageAllQuotations, canWriteQuotations, getUser } from '../../utils/permissions';
import './Quotation.css';

const STATUS_OPTIONS = ['All', 'Draft', 'Sent', 'Accepted', 'Rejected'] as const;

export default function QuotationList() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [quotations, setQuotations] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [busyId, setBusyId] = useState<number | null>(null);

  const canWrite = canWriteQuotations();
  const canManageAll = canManageAllQuotations();
  const canDelete = canDeleteQuotation();
  const currentUser = getUser();
  const currentUserId = Number(currentUser.id || currentUser.userId || 0);
  const currentUsername = String(currentUser.username || '').trim().toLowerCase();
  const currentFullName = String(currentUser.full_name || localStorage.getItem('user_name') || '').trim().toLowerCase();

  const canModifyRow = (q: any) => {
    if (!canWrite) return false;
    if (canManageAll) return true;
    const ownerId = Number(q.created_by_user_id || 0);
    if (ownerId > 0 && currentUserId > 0) return ownerId === currentUserId;
    const prep = String(q.prepared_by || '').trim().toLowerCase();
    return Boolean(prep && (prep === currentUsername || prep === currentFullName));
  };

  const fetchQuotations = async () => {
    setLoading(true);
    try {
      const data = await window.electron?.getQuotations?.();
      setQuotations(Array.isArray(data) ? data : []);
    } catch (err: any) {
      showToast(err?.message || 'Unable to load quotations right now.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQuotations();
  }, []);

  useAutoRefresh(['quotations'], fetchQuotations);

  const filteredQuotations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return quotations.filter((row) => {
      if (statusFilter !== 'All' && String(row.status || 'Draft').toLowerCase() !== statusFilter.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      const haystack = `${row.quote_number || ''} ${row.customer_name || ''} ${row.company_name || ''} ${row.customer_mobile || ''} ${row.prepared_by || ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [quotations, searchQuery, statusFilter]);

  const handleDelete = async (id: number) => {
    if (!confirm('Delete this quotation? This cannot be undone.')) return;
    setBusyId(id);
    try {
      await window.electron?.deleteQuotation?.(id);
      setQuotations((prev) => prev.filter((q) => q.id !== id));
      showToast('Quotation deleted.', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Unable to delete quotation.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDuplicate = async (id: number) => {
    setBusyId(id);
    try {
      const res = await window.electron?.duplicateQuotation?.(id);
      if (res?.id) {
        showToast(`Created duplicate draft ${res.quoteNumber || ''}`.trim(), 'success');
        navigate(`/quotations/edit/${res.id}`);
      }
    } catch (e: any) {
      showToast(e?.message || 'Unable to duplicate quotation.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleStatusChange = async (id: number, status: string) => {
    setBusyId(id);
    try {
      await window.electron?.updateQuotationStatus?.({ id, status });
      setQuotations((prev) => prev.map((row) => (row.id === id ? { ...row, status } : row)));
      showToast(`Status updated to ${status}.`, 'success');
    } catch (e: any) {
      showToast(e?.message || 'Unable to update quotation status.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleExportPdf = async (id: number) => {
    setBusyId(id);
    try {
      const res = await window.electron?.quotationExportPdf?.({ id });
      if (res?.success) {
        showToast('Quotation PDF saved.', 'success');
      }
    } catch (e: any) {
      showToast(e?.message || 'Unable to export quotation PDF.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const formatDate = (d: string) => (d ? new Date(d).toLocaleDateString('en-GB') : '—');

  const statusColors: Record<string, string> = {
    Draft: '#94a3b8',
    Sent: '#3b82f6',
    Accepted: '#10b981',
    Rejected: '#ef4444',
  };

  return (
    <DashboardLayout title="Quotations">
      <div className="quot-page">
        <div className="quot-topbar">
          <div>
            <h1 className="quot-page-title">Quotation Builder</h1>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              Create, revise, export official PDF quotations, and manage shared staff records.
            </p>
          </div>
          {canWrite && (
            <button className="quot-btn-primary" onClick={() => navigate('/quotations/create')}>
              <Plus size={16} /> New Quotation
            </button>
          )}
        </div>

        <div className="quot-toolbar-filters">
          <div className="quot-status-tabs">
            {STATUS_OPTIONS.map((st) => (
              <button
                key={st}
                type="button"
                className={`quot-status-tab ${statusFilter === st ? 'active' : ''}`}
                onClick={() => setStatusFilter(st)}
              >
                {st}
              </button>
            ))}
          </div>
          <div style={{ position: 'relative', minWidth: 260 }}>
            <Search size={15} className="quot-search-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search quote #, customer, company, staff..."
              style={{
                width: '100%',
                padding: '0.5rem 0.85rem 0.5rem 2.15rem',
                borderRadius: 8,
                border: '1px solid var(--border-color)',
                background: 'var(--input-bg)',
                color: 'var(--text-primary)',
                fontSize: '0.86rem',
              }}
            />
          </div>
        </div>

        {loading ? (
          <div style={{ textAlign: 'center', padding: '4rem', color: 'var(--text-secondary)' }}>Loading quotations...</div>
        ) : filteredQuotations.length === 0 ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={{
              textAlign: 'center',
              padding: '4.5rem',
              background: 'var(--bg-secondary)',
              borderRadius: 16,
              border: '1px solid var(--border-color)',
            }}
          >
            <FileText size={48} style={{ color: 'var(--text-secondary)', opacity: 0.4, marginBottom: '1rem' }} />
            <h3 style={{ color: 'var(--text-primary)', margin: '0 0 0.5rem' }}>
              {quotations.length === 0 ? 'No Quotations Yet' : 'No Matching Quotations'}
            </h3>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '1.5rem' }}>
              {quotations.length === 0
                ? 'Create your first official Leading Edge quotation using catalog or custom products.'
                : 'Try adjusting the search text or status filter.'}
            </p>
            {canWrite && (
              <button className="quot-btn-primary" onClick={() => navigate('/quotations/create')}>
                <Plus size={16} /> Create Quotation
              </button>
            )}
          </motion.div>
        ) : (
          <div className="quot-card" style={{ padding: 0, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--table-header-bg, var(--input-bg))' }}>
                  {['Quote #', 'Customer', 'Source', 'Date', 'Valid Until', 'Grand Total (৳)', 'Prepared By', 'Status', 'Actions'].map((h) => (
                    <th
                      key={h}
                      style={{
                        padding: '0.85rem 1rem',
                        textAlign: 'left',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        color: 'var(--text-secondary)',
                        borderBottom: '1px solid var(--border-color)',
                      }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredQuotations.map((q, i) => {
                  const allowEdit = canModifyRow(q);
                  return (
                    <motion.tr
                      key={q.id}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: Math.min(i * 0.03, 0.3) }}
                      style={{ borderBottom: '1px solid var(--border-color)' }}
                    >
                      <td style={{ padding: '0.9rem 1rem', fontWeight: 700, color: 'var(--accent-color)', whiteSpace: 'nowrap' }}>
                        {q.quote_number || `#${q.id}`}
                      </td>
                      <td style={{ padding: '0.9rem 1rem', color: 'var(--text-primary)' }}>
                        <div style={{ fontWeight: 600 }}>{q.customer_name || 'Walk-in / Untitled'}</div>
                        {q.company_name && <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{q.company_name}</div>}
                      </td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        <span className="quot-source-badge">
                          {q.source === 'website_cart' ? 'Website Cart' : q.source === 'portal' ? 'Portal' : 'Desktop'}
                        </span>
                      </td>
                      <td style={{ padding: '0.9rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                        {formatDate(q.quote_date)}
                      </td>
                      <td style={{ padding: '0.9rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                        {formatDate(q.valid_until)}
                      </td>
                      <td style={{ padding: '0.9rem 1rem', fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        <div>{(Number(q.grand_total) || 0).toLocaleString()}</div>
                        {Number(q.advance_required || 0) > 0 && (
                          <div style={{ fontSize: '0.72rem', fontWeight: 500, color: '#ef4444' }}>
                            Adv: ৳{Math.round(Number(q.advance_required)).toLocaleString()}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.9rem 1rem', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                        {q.prepared_by || '—'}
                      </td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        {allowEdit ? (
                          <select
                            value={q.status || 'Draft'}
                            disabled={busyId === q.id}
                            onChange={(e) => handleStatusChange(q.id, e.target.value)}
                            aria-label={`Status for quotation ${q.quote_number || q.id}`}
                            style={{
                              padding: '0.25rem 0.55rem',
                              borderRadius: 16,
                              border: `1px solid ${(statusColors[q.status] || '#888')}55`,
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              background: (statusColors[q.status] || '#888') + '22',
                              color: statusColors[q.status] || '#888',
                            }}
                          >
                            {['Draft', 'Sent', 'Accepted', 'Rejected'].map((st) => (
                              <option key={st} value={st}>{st}</option>
                            ))}
                          </select>
                        ) : (
                          <span
                            style={{
                              padding: '0.2rem 0.7rem',
                              borderRadius: 20,
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              background: (statusColors[q.status] || '#888') + '22',
                              color: statusColors[q.status] || '#888',
                            }}
                          >
                            {q.status}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '0.9rem 1rem' }}>
                        <div style={{ display: 'flex', gap: '0.4rem' }}>
                          <button
                            className="quot-btn-secondary"
                            style={{ padding: '0.32rem 0.55rem', fontSize: '0.78rem' }}
                            onClick={() => navigate(`/quotations/preview/${q.id}`)}
                            title="Preview / Print"
                          >
                            <Eye size={14} />
                          </button>
                          <button
                            className="quot-btn-secondary"
                            style={{ padding: '0.32rem 0.55rem', fontSize: '0.78rem' }}
                            onClick={() => handleExportPdf(q.id)}
                            disabled={busyId === q.id}
                            title="Download Official PDF"
                          >
                            <Download size={14} />
                          </button>
                          {allowEdit && (
                            <button
                              className="quot-btn-secondary"
                              style={{ padding: '0.32rem 0.55rem', fontSize: '0.78rem' }}
                              onClick={() => navigate(`/quotations/edit/${q.id}`)}
                              title="Edit Quotation"
                            >
                              <Edit2 size={14} />
                            </button>
                          )}
                          {canWrite && (
                            <button
                              className="quot-btn-secondary"
                              style={{ padding: '0.32rem 0.55rem', fontSize: '0.78rem' }}
                              onClick={() => handleDuplicate(q.id)}
                              disabled={busyId === q.id}
                              title="Duplicate as New Draft"
                            >
                              <Copy size={14} />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              className="quot-remove-btn"
                              style={{ border: '1px solid var(--border-color)', borderRadius: 8, padding: '0.32rem 0.55rem' }}
                              onClick={() => handleDelete(q.id)}
                              disabled={busyId === q.id}
                              title="Delete"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
