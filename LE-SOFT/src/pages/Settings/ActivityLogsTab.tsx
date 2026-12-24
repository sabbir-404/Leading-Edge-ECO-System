import React, { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Download, Search, Eye, X, Shield, Clock } from 'lucide-react';
import { useToast } from '../../context/ToastContext';

interface ActivityLogRow {
    id: number;
    module: string;
    action: string;
    entity_type?: string | null;
    entity_id?: string | null;
    description?: string | null;
    old_value?: string | null;
    new_value?: string | null;
    actor_user_id?: number | null;
    actor_username?: string | null;
    actor_display_name?: string | null;
    source_app?: string | null;
    outcome?: string | null;
    metadata?: Record<string, any> | null;
    ip_address?: string | null;
    performed_at?: string | null;
}

interface ActivityLogsTabProps {
    mode: 'me' | 'admin';
}

const escapeCsvCell = (val: unknown): string => {
    let str = String(val ?? '');
    if (str.length > 0 && ['=', '+', '-', '@', '\t', '\r'].includes(str[0])) {
        str = `'${str}`;
    }
    return `"${str.replace(/"/g, '""')}"`;
};

export const ActivityLogsTab: React.FC<ActivityLogsTabProps> = ({ mode }) => {
    const { showToast } = useToast();
    const isAdmin = mode === 'admin';
    const PAGE_SIZE = isAdmin ? 25 : 20;

    const [items, setItems] = useState<ActivityLogRow[]>([]);
    const [total, setTotal] = useState(0);
    const [offset, setOffset] = useState(0);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [selectedRow, setSelectedRow] = useState<ActivityLogRow | null>(null);

    // Filter state
    const [search, setSearch] = useState('');
    const [userSearch, setUserSearch] = useState('');
    const [moduleFilter, setModuleFilter] = useState('');
    const [sourceFilter, setSourceFilter] = useState('');
    const [outcomeFilter, setOutcomeFilter] = useState('');
    const [entityIdFilter, setEntityIdFilter] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    const fetchLogs = useCallback(async (nextOffset = 0) => {
        setLoading(true);
        setError('');
        try {
            const toIso = (d: string, end = false) => (d ? `${d}${end ? 'T23:59:59Z' : 'T00:00:00Z'}` : null);
            const res = isAdmin
                ? await (window as any).electron?.getAdminActivityLogs?.({
                    userSearch: userSearch.trim() || null,
                    search: search.trim() || null,
                    module: moduleFilter || null,
                    sourceApp: sourceFilter || null,
                    outcome: outcomeFilter || null,
                    entityId: entityIdFilter.trim() || null,
                    dateFrom: toIso(dateFrom, false),
                    dateTo: toIso(dateTo, true),
                    limit: PAGE_SIZE,
                    offset: nextOffset,
                })
                : await (window as any).electron?.getMyActivityLogs?.({
                    search: search.trim() || null,
                    module: moduleFilter || null,
                    outcome: outcomeFilter || null,
                    dateFrom: toIso(dateFrom, false),
                    dateTo: toIso(dateTo, true),
                    limit: PAGE_SIZE,
                    offset: nextOffset,
                });

            if (!res || res.success === false) {
                setError(res?.error || 'Unable to load activity logs.');
                setItems([]);
                setTotal(0);
            } else {
                setItems(Array.isArray(res.items) ? res.items : []);
                setTotal(Number(res.total || 0));
                setOffset(Number(res.offset || nextOffset));
            }
        } catch (err: any) {
            setError(err?.message || 'Unable to load activity logs.');
            setItems([]);
            setTotal(0);
        } finally {
            setLoading(false);
        }
    }, [isAdmin, userSearch, search, moduleFilter, sourceFilter, outcomeFilter, entityIdFilter, dateFrom, dateTo, PAGE_SIZE]);

    useEffect(() => {
        void fetchLogs(0);
    }, [mode]);

    const handleExportCsv = async () => {
        if (!isAdmin) return;
        try {
            const toIso = (d: string, end = false) => (d ? `${d}${end ? 'T23:59:59Z' : 'T00:00:00Z'}` : null);
            const res = await (window as any).electron?.getAdminActivityLogs?.({
                userSearch: userSearch.trim() || null,
                search: search.trim() || null,
                module: moduleFilter || null,
                sourceApp: sourceFilter || null,
                outcome: outcomeFilter || null,
                entityId: entityIdFilter.trim() || null,
                dateFrom: toIso(dateFrom, false),
                dateTo: toIso(dateTo, true),
                limit: 500,
                offset: 0,
            });
            if (!res?.success) {
                showToast(res?.error || 'Failed to export activity logs.', 'error');
                return;
            }
            const rows: ActivityLogRow[] = Array.isArray(res.items) ? res.items : [];
            const header = ['ID', 'Timestamp', 'User ID', 'Username', 'Display Name', 'Source', 'Module', 'Action', 'Outcome', 'Entity Type', 'Entity ID', 'Description', 'IP Address'];
            const csvLines = [
                header.join(','),
                ...rows.map((r) => [
                    escapeCsvCell(r.id),
                    escapeCsvCell(r.performed_at),
                    escapeCsvCell(r.actor_user_id),
                    escapeCsvCell(r.actor_username),
                    escapeCsvCell(r.actor_display_name),
                    escapeCsvCell(r.source_app),
                    escapeCsvCell(r.module),
                    escapeCsvCell(r.action),
                    escapeCsvCell(r.outcome),
                    escapeCsvCell(r.entity_type),
                    escapeCsvCell(r.entity_id),
                    escapeCsvCell(r.description),
                    escapeCsvCell(r.ip_address),
                ].join(',')),
            ];
            const blob = new Blob([csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `le-activity-audit-${new Date().toISOString().slice(0, 10)}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            await (window as any).electron?.recordUserActivity?.({
                module: 'admin',
                action: 'AUDIT_LOG_EXPORT',
                entityType: 'system_audit_log',
                description: `Exported ${rows.length} activity audit log rows to CSV`,
                metadata: { row_count: rows.length },
            });
            showToast(`Exported ${rows.length} audit log records.`, 'success');
        } catch (err: any) {
            showToast(err?.message || 'CSV export failed.', 'error');
        }
    };

    const inputStyle: React.CSSProperties = {
        padding: '0.58rem 0.78rem',
        borderRadius: '8px',
        border: '1px solid var(--border-color)',
        background: 'var(--input-bg)',
        color: 'var(--text-primary)',
        fontSize: '0.84rem',
        outline: 'none',
    };

    const badgeStyle = (kind: string): React.CSSProperties => {
        const k = kind.toLowerCase();
        if (k === 'success') return { background: 'rgba(16,185,129,0.14)', color: '#059669' };
        if (k === 'failure') return { background: 'rgba(239,68,68,0.14)', color: '#dc2626' };
        if (k === 'portal') return { background: 'rgba(59,130,246,0.14)', color: '#2563eb' };
        if (k === 'desktop') return { background: 'rgba(139,92,246,0.14)', color: '#7c3aed' };
        return { background: 'var(--input-bg)', color: 'var(--text-secondary)' };
    };

    const page = Math.floor(offset / PAGE_SIZE) + 1;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    return (
        <div style={{
            background: 'var(--card-bg)',
            border: '1px solid var(--border-color)',
            borderRadius: '14px',
            padding: '1.5rem',
        }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1.25rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div style={{
                        width: '38px', height: '38px', borderRadius: '10px',
                        background: isAdmin ? 'rgba(99,102,241,0.12)' : 'rgba(249,115,22,0.12)',
                        color: isAdmin ? '#6366f1' : 'var(--accent-color)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                    }}>
                        {isAdmin ? <Shield size={20} /> : <Clock size={20} />}
                    </div>
                    <div>
                        <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>
                            {isAdmin ? 'Administrator Activity Audit Dashboard' : 'My Activity History'}
                        </h2>
                        <p style={{ margin: '2px 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                            {isAdmin
                                ? 'Centralized, immutable activity ledger across all Staff Portal and LE-SOFT Desktop accounts.'
                                : 'Your personal activity recorded across both Staff Portal and LE-SOFT Desktop.'}
                        </p>
                    </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {isAdmin && (
                        <button
                            type="button"
                            onClick={handleExportCsv}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                                padding: '0.55rem 0.95rem', borderRadius: '8px',
                                border: '1px solid var(--border-color)', background: 'var(--input-bg)',
                                color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.83rem', cursor: 'pointer',
                            }}
                        >
                            <Download size={15} /> Export CSV
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => fetchLogs(0)}
                        disabled={loading}
                        style={{
                            display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                            padding: '0.55rem 0.95rem', borderRadius: '8px', border: 'none',
                            background: 'var(--accent-color)', color: '#fff',
                            fontWeight: 600, fontSize: '0.83rem', cursor: 'pointer',
                        }}
                    >
                        <RefreshCw size={15} /> Refresh
                    </button>
                </div>
            </div>

            {/* Filter Bar */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: '0.6rem',
                marginBottom: '1rem',
            }}>
                {isAdmin && (
                    <input
                        style={inputStyle}
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Filter by user..."
                    />
                )}
                <input
                    style={inputStyle}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search description / action..."
                />
                <select style={inputStyle} value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
                    <option value="">All modules</option>
                    <option value="auth">Authentication</option>
                    <option value="account">Account & Profile</option>
                    <option value="make">MAKE</option>
                    <option value="users">Users</option>
                    <option value="admin">Administration</option>
                </select>
                {isAdmin && (
                    <select style={inputStyle} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
                        <option value="">All sources</option>
                        <option value="portal">Staff Portal</option>
                        <option value="desktop">LE-SOFT Desktop</option>
                        <option value="system">System</option>
                    </select>
                )}
                <select style={inputStyle} value={outcomeFilter} onChange={(e) => setOutcomeFilter(e.target.value)}>
                    <option value="">All outcomes</option>
                    <option value="success">Success</option>
                    <option value="failure">Failure</option>
                </select>
                {isAdmin && (
                    <input
                        style={inputStyle}
                        value={entityIdFilter}
                        onChange={(e) => setEntityIdFilter(e.target.value)}
                        placeholder="Record ID..."
                    />
                )}
                <input style={inputStyle} type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="From date" />
                <input style={inputStyle} type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="To date" />
                <button
                    type="button"
                    onClick={() => fetchLogs(0)}
                    style={{
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem',
                        padding: '0.55rem 0.9rem', borderRadius: '8px', border: 'none',
                        background: 'var(--accent-color)', color: '#fff', fontWeight: 600, fontSize: '0.84rem', cursor: 'pointer',
                    }}
                >
                    <Search size={14} /> Filter
                </button>
            </div>

            {error && (
                <div style={{ padding: '0.85rem 1rem', borderRadius: '10px', background: 'rgba(239,68,68,0.08)', color: '#dc2626', border: '1px solid rgba(239,68,68,0.25)', marginBottom: '1rem', fontSize: '0.86rem' }}>
                    {error}
                </div>
            )}

            <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: '10px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
                    <thead>
                        <tr style={{ background: 'var(--input-bg)', textAlign: 'left' }}>
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>Time</th>
                            {isAdmin && <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>User</th>}
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>Source</th>
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>Module / Action</th>
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>Description</th>
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}>Outcome</th>
                            <th style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid var(--border-color)' }}></th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading ? (
                            <tr>
                                <td colSpan={isAdmin ? 7 : 6} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                    Loading activity logs...
                                </td>
                            </tr>
                        ) : items.length === 0 ? (
                            <tr>
                                <td colSpan={isAdmin ? 7 : 6} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                    No activity records matched your filters.
                                </td>
                            </tr>
                        ) : (
                            items.map((row) => (
                                <tr key={row.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                                    <td style={{ padding: '0.7rem 0.85rem', whiteSpace: 'nowrap', fontSize: '0.77rem', color: 'var(--text-secondary)' }}>
                                        {row.performed_at ? new Date(row.performed_at).toLocaleString() : '—'}
                                    </td>
                                    {isAdmin && (
                                        <td style={{ padding: '0.7rem 0.85rem' }}>
                                            <div style={{ fontWeight: 600 }}>{row.actor_display_name || row.actor_username || 'System'}</div>
                                            <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>@{row.actor_username || 'system'}</div>
                                        </td>
                                    )}
                                    <td style={{ padding: '0.7rem 0.85rem' }}>
                                        <span style={{ ...badgeStyle(row.source_app || 'desktop'), padding: '2px 8px', borderRadius: '999px', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                                            {row.source_app || 'desktop'}
                                        </span>
                                    </td>
                                    <td style={{ padding: '0.7rem 0.85rem' }}>
                                        <div style={{ fontWeight: 600 }}>{row.module}</div>
                                        <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{row.action}</div>
                                    </td>
                                    <td style={{ padding: '0.7rem 0.85rem' }}>
                                        <div>{row.description || '—'}</div>
                                        {row.entity_id && (
                                            <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                                                {row.entity_type || 'record'} #{row.entity_id}
                                            </div>
                                        )}
                                    </td>
                                    <td style={{ padding: '0.7rem 0.85rem' }}>
                                        <span style={{ ...badgeStyle(row.outcome || 'success'), padding: '2px 8px', borderRadius: '999px', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase' }}>
                                            {row.outcome || 'success'}
                                        </span>
                                    </td>
                                    <td style={{ padding: '0.7rem 0.85rem' }}>
                                        <button
                                            type="button"
                                            onClick={() => setSelectedRow(row)}
                                            style={{
                                                display: 'inline-flex', alignItems: 'center', gap: '4px',
                                                padding: '4px 9px', borderRadius: '6px',
                                                border: '1px solid var(--border-color)', background: 'transparent',
                                                color: 'var(--text-primary)', fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer',
                                            }}
                                        >
                                            <Eye size={13} /> Details
                                        </button>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* Pagination */}
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginTop: '0.9rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                <span>
                    Showing {total > 0 ? offset + 1 : 0}–{Math.min(total, offset + PAGE_SIZE)} of {total} events (Page {page} of {totalPages})
                </span>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                        type="button"
                        disabled={offset <= 0 || loading}
                        onClick={() => fetchLogs(Math.max(0, offset - PAGE_SIZE))}
                        style={{ ...inputStyle, cursor: offset > 0 ? 'pointer' : 'not-allowed', opacity: offset > 0 ? 1 : 0.45, fontWeight: 600 }}
                    >
                        ← Previous
                    </button>
                    <button
                        type="button"
                        disabled={offset + PAGE_SIZE >= total || loading}
                        onClick={() => fetchLogs(offset + PAGE_SIZE)}
                        style={{ ...inputStyle, cursor: offset + PAGE_SIZE < total ? 'pointer' : 'not-allowed', opacity: offset + PAGE_SIZE < total ? 1 : 0.45, fontWeight: 600 }}
                    >
                        Next →
                    </button>
                </div>
            </div>

            {/* Event Detail Modal */}
            {selectedRow && (
                <div
                    role="dialog"
                    aria-modal="true"
                    onClick={() => setSelectedRow(null)}
                    style={{
                        position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(15,23,42,0.62)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
                    }}
                >
                    <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width: '100%', maxWidth: '620px', maxHeight: '85vh', overflowY: 'auto',
                            background: 'var(--card-bg)', color: 'var(--text-primary)',
                            border: '1px solid var(--border-color)', borderRadius: '14px',
                            boxShadow: '0 24px 64px rgba(0,0,0,0.35)',
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.25rem', borderBottom: '1px solid var(--border-color)' }}>
                            <h3 style={{ margin: 0, fontSize: '1rem' }}>Activity Event #{selectedRow.id}</h3>
                            <button type="button" onClick={() => setSelectedRow(null)} aria-label="Close" style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                                <X size={18} />
                            </button>
                        </div>
                        <div style={{ padding: '1.15rem 1.25rem', display: 'flex', flexDirection: 'column', gap: '0.85rem', fontSize: '0.86rem' }}>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>USER</strong><div>{selectedRow.actor_display_name || selectedRow.actor_username || 'System'} (@{selectedRow.actor_username || 'system'})</div></div>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>TIMESTAMP</strong><div>{selectedRow.performed_at ? new Date(selectedRow.performed_at).toLocaleString() : '—'}</div></div>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>MODULE / ACTION</strong><div>{selectedRow.module} · {selectedRow.action}</div></div>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>SOURCE / OUTCOME</strong><div>{selectedRow.source_app || 'desktop'} · {selectedRow.outcome || 'success'}</div></div>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>TARGET</strong><div>{selectedRow.entity_type ? `${selectedRow.entity_type} #${selectedRow.entity_id || ''}` : '—'}</div></div>
                                <div><strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>IP ADDRESS</strong><div>{selectedRow.ip_address || '—'}</div></div>
                            </div>
                            <div>
                                <strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>DESCRIPTION</strong>
                                <p style={{ margin: '4px 0 0' }}>{selectedRow.description || '—'}</p>
                            </div>
                            <div>
                                <strong style={{ color: 'var(--text-secondary)', fontSize: '0.74rem' }}>SANITIZED METADATA</strong>
                                <pre style={{ margin: '4px 0 0', padding: '0.75rem', borderRadius: '8px', background: 'var(--input-bg)', border: '1px solid var(--border-color)', overflow: 'auto', maxHeight: '200px', fontSize: '0.78rem' }}>
                                    {JSON.stringify(selectedRow.metadata || {}, null, 2)}
                                </pre>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
