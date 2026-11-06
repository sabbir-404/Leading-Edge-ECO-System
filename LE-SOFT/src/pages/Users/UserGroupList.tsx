import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Trash2, Shield, Edit2, Check, X, Power } from 'lucide-react';
import { motion } from 'framer-motion';
import DashboardLayout from '../../components/DashboardLayout';
import '../Accounting/Masters/Masters.css';
import './Users.css';

const PERMISSION_KEYS = [
    // Masters
    'read_group', 'write_group', 'read_ledger', 'write_ledger', 'read_voucher_type', 'write_voucher_type',
    'read_currencies', 'write_currencies', 'read_stock_group', 'write_stock_group', 'read_stock_items', 'write_stock_items',
    'read_units', 'write_units', 'read_products', 'write_products', 'delete_products', 'read_godowns', 'write_godowns',
    'read_product_ledger', 'edit_product_information', 'manage_product_origins', 'manage_product_model_rules', 'manage_product_attributes',
    'manage_low_stock_alerts', 'read_damaged_goods', 'manage_damaged_goods',
    // Billing
    'read_bill', 'write_bill', 'alter_bill', 'add_bill_items', 'see_all_bills', 'adjust_bill_price', 'delete_bill', 'initiate_exchange', 'approve_bill',
    // Accounts
    'read_accounts', 'write_accounts',
    // CRM
    'read_customer', 'write_customer', 'delete_customer', 'read_quotation', 'write_quotation', 'see_all_customers', 'view_customer_contact', 'view_customer_financials', 'view_customer_ledger',
    // MAKE
    'read_make', 'write_make', 'alter_make', 'read_make_catalog', 'write_make_catalog', 'create_product_from_place_order', 'manage_global_product_attributes', 'set_make_cost_price', 'set_make_sale_price',
    'view_product_blueprint', 'view_product_drawing', 'view_product_cost_price', 'view_product_sale_price', 'view_product_max_discount',
    'approve_make_order', 'make_record_payment', 'record_make_order_payment', 'request_make_production_approval', 'decide_make_production_approval', 'update_make_production_stage',
    'read_make_costing_requests', 'read_all_make_costing_requests', 'create_make_costing_request', 'price_make_costing_request', 'delete_make_costing_request', 'place_order_from_costing_request', 'access_make_sales_portal',
    // HRM
    'read_hrm', 'write_hrm', 'approve_leave', 'view_payroll',
    // Settings & Security
    'manage_users', 'manage_groups', 'manage_sessions', 'manage_permissions', 'manage_settings',
    // Reports
    'read_sales_report', 'read_inventory_report', 'read_financial_report', 'read_product_history',
    // Website
    'manage_website',
    // Communications & Logistics
    'read_email', 'write_email', 'manage_shipping',
    // Procurement
    'read_purchase_requisition', 'create_purchase_requisition', 'approve_store_requisition',
    'add_purchase_estimates', 'audit_purchase_requisition', 'director_approve_purchase_requisition',
    'purchase_requisition', 'receive_purchase_requisition', 'complete_purchase_requisition', 'alter_purchase_requisition',
    'view_purchase_requisition_pricing', 'view_purchase_requisition_audit'
];
const PORTAL_SYNC_PERMISSION_KEY = '_le_portal_sync_enabled';
const isPortalSyncEnabled = (value: any, fallback = true) => {
    if (value === undefined || value === null) return fallback;
    return ![false, 0, '0', 'false', 'no', 'off', ''].includes(typeof value === 'string' ? value.trim().toLowerCase() : value);
};

const UserGroupList: React.FC = () => {
    const navigate = useNavigate();
    const [groups, setGroups] = useState<any[]>([]);
    const [search, setSearch] = useState('');
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editPerms, setEditPerms] = useState<any>({});
    const [editDescription, setEditDescription] = useState('');
    const [editPortalSyncEnabled, setEditPortalSyncEnabled] = useState(true);
    const [permSearch, setPermSearch] = useState('');
    const [syncNotice, setSyncNotice] = useState('');

    const fetchGroups = async () => {
        const requestingUserId = parseInt(localStorage.getItem('user_id') || '0');
        // @ts-ignore
        const data = await window.electron.getUserGroups({ requestingUserId });
        setGroups((data || []).map((group: any) => {
            const permissions = typeof group.permissions === 'string'
                ? (() => { try { return JSON.parse(group.permissions || '{}'); } catch { return {}; } })()
                : { ...(group.permissions || {}) };
            return { ...group, permissions: { ...permissions, read_quotation: true, write_quotation: true } };
        }));
    };
    useEffect(() => { fetchGroups(); }, []);

    const userRole = localStorage.getItem('user_role') || '';
    const isSuperAdmin = userRole === 'superadmin';

    const filtered = groups.filter(g =>
        g.name?.toLowerCase().includes(search.toLowerCase()) &&
        (isSuperAdmin || g.name?.toLowerCase() !== 'superadmin')
    );

    const handleDelete = async (id: number) => {
        if (!confirm('Delete this user group?')) return;
        // @ts-ignore
        await window.electron.deleteUserGroup(id);
        fetchGroups();
    };

    const toggleGroupActive = async (group: any) => {
        // @ts-ignore
        await window.electron.updateUserGroup({ ...group, is_active: group.is_active === false });
        fetchGroups();
    };

    const startEdit = (group: any) => {
        setEditingId(group.id);
        const p = group.permissions;
        let parsed: any = {};
        if (typeof p === 'object' && p !== null) parsed = p;
        else if (typeof p === 'string') { try { parsed = JSON.parse(p || '{}'); } catch { parsed = {}; } }
        setEditPerms({ ...parsed, read_quotation: true, write_quotation: true });
        setEditPortalSyncEnabled(isPortalSyncEnabled(parsed[PORTAL_SYNC_PERMISSION_KEY], true));
        setEditDescription(group.description || '');
        setPermSearch('');
    };

    const saveEdit = async (group: any) => {
        try {
            // @ts-ignore
            const result = await window.electron.updateUserGroup({ ...group, description: editDescription.trim(), permissions: { ...editPerms, [PORTAL_SYNC_PERMISSION_KEY]: editPortalSyncEnabled } });
            setEditingId(null);
            setEditDescription('');
            setPermSearch('');
            const issues = [
                result?.websiteSync?.success === false ? `portal: ${result.websiteSync.message || 'retry after the network is available'}` : '',
                result?.cloudSync?.success === false ? `Supabase: ${result.cloudSync.message || 'mirror update failed'}` : '',
            ].filter(Boolean);
            setSyncNotice(issues.length ? `Group saved in the active database, but synchronization needs attention (${issues.join('; ')}).` : (result?.websiteSync?.message || 'Group settings saved and portal members synchronized.'));
            fetchGroups();
        } catch (error: any) {
            setSyncNotice(`Group was not saved: ${error?.message || 'database update failed.'}`);
        }
    };

    const togglePerm = (key: string) => {
        if (key === 'read_quotation' || key === 'write_quotation') return;
        setEditPerms((prev: any) => ({ ...prev, [key]: !prev[key] }));
    };

    const getPermEntries = (permissions: any) => {
        const pRaw = permissions;
        let perms: any = {};
        if (typeof pRaw === 'object' && pRaw !== null) perms = pRaw;
        else if (typeof pRaw === 'string') { try { perms = JSON.parse(pRaw || '{}'); } catch {} }
        return Object.keys(perms).filter(key => key !== PORTAL_SYNC_PERMISSION_KEY && perms[key]);
    };

    return (
        <DashboardLayout title="User Groups">
            <div className="users-page">
                <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="users-toolbar">
                    <div className="users-title">
                        <h1>User Groups</h1>
                        <p>Manage role templates and the permissions assigned to each department.</p>
                    </div>
                    <div className="users-actions">
                        <div className="users-search">
                            <Search size={18} />
                            <input placeholder="Search groups..." value={search} onChange={e => setSearch(e.target.value)} />
                        </div>
                        <motion.button className="create-btn" whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} onClick={() => navigate('/users/groups/create')}>
                            <Plus size={18} /> New Group
                        </motion.button>
                    </div>
                </motion.div>

                {syncNotice && <div role="status" style={{ margin: '0 0 1rem', padding: '0.85rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--card-bg)', color: 'var(--text-primary)' }}>{syncNotice}</div>}

                <motion.div className="groups-grid" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.1 }}>
                    {filtered.map((group, i) => {
                        const activePerms = getPermEntries(group.permissions);
                        const isEditing = editingId === group.id;

                        return (
                            <motion.div key={group.id} className={`group-card ${group.is_active === false ? 'disabled' : ''}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}>
                                <div className="group-card-header">
                                    <div>
                                        <div className="group-name">
                                            <Shield size={17} style={{ color: 'var(--accent-color)' }} />
                                            {group.name}
                                            <span className={`group-status ${group.is_active === false ? 'inactive' : 'active'}`}>
                                                {group.is_active === false ? 'Disabled' : 'Active'}
                                            </span>
                                            <span className={`group-status ${isPortalSyncEnabled(group.permissions?.[PORTAL_SYNC_PERMISSION_KEY], true) ? 'active' : 'inactive'}`}>
                                                {isPortalSyncEnabled(group.permissions?.[PORTAL_SYNC_PERMISSION_KEY], true) ? 'Portal sync on' : 'Portal sync off'}
                                            </span>
                                        </div>
                                        {isEditing ? (
                                            <>
                                                <textarea
                                                    className="group-description-input"
                                                    value={editDescription}
                                                    onChange={e => setEditDescription(e.target.value)}
                                                    placeholder="Describe this user group..."
                                                    rows={3}
                                                />
                                                <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', marginTop: '0.75rem', color: 'var(--text-primary)', cursor: 'pointer' }}>
                                                    <input type="checkbox" checked={editPortalSyncEnabled} onChange={e => setEditPortalSyncEnabled(e.target.checked)} style={{ marginTop: '0.2rem', accentColor: 'var(--accent-color)' }} />
                                                    <span>
                                                        <strong>Sync group members to the staff portal</strong>
                                                        <small style={{ display: 'block', marginTop: '0.2rem', color: 'var(--text-secondary)' }}>Turning this off preserves portal accounts and quotations, but disables members' portal access.</small>
                                                    </span>
                                                </label>
                                            </>
                                        ) : (
                                            <p className="group-description">{group.description || 'No description provided.'}</p>
                                        )}
                                    </div>
                                    <div className="group-actions">
                                        {isEditing ? (
                                            <>
                                                <button className="icon-btn" onClick={() => saveEdit(group)} title="Save"><Check size={16} /></button>
                                                <button className="icon-btn danger" onClick={() => { setEditingId(null); setEditDescription(''); setPermSearch(''); }} title="Cancel"><X size={16} /></button>
                                            </>
                                        ) : (
                                            <>
                                                <button className="icon-btn" onClick={() => startEdit(group)} title="Edit group" aria-label="Edit group"><Edit2 size={16} /></button>
                                                <button className={`icon-btn ${group.is_active === false ? 'success' : 'warning'}`} onClick={() => toggleGroupActive(group)} title={group.is_active === false ? 'Enable group' : 'Disable group'} aria-label={group.is_active === false ? 'Enable group' : 'Disable group'}><Power size={16} /></button>
                                                <button className="icon-btn danger" onClick={() => handleDelete(group.id)} title="Delete group" aria-label="Delete group"><Trash2 size={16} /></button>
                                            </>
                                        )}
                                    </div>
                                </div>

                                {!isEditing ? (
                                    <div className="permission-summary">
                                        {activePerms.slice(0, 7).map(key => <span key={key} className="permission-pill">{key}</span>)}
                                        {activePerms.length > 7 && <span className="permission-pill muted">+{activePerms.length - 7} more</span>}
                                        {activePerms.length === 0 && <span className="permission-pill muted">No permissions</span>}
                                    </div>
                                ) : (
                                    <>
                                        <div style={{ marginBottom: '1rem', padding: '0 0.2rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--input-bg)', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '0.4rem 0.8rem' }}>
                                                <Search size={14} style={{ color: 'var(--text-secondary)' }} />
                                                <input
                                                    placeholder="Search permissions..."
                                                    value={permSearch}
                                                    onChange={e => setPermSearch(e.target.value)}
                                                    style={{ border: 'none', background: 'transparent', color: 'var(--text-primary)', fontSize: '0.85rem', outline: 'none', width: '100%' }}
                                                />
                                                {permSearch && (
                                                    <button type="button" onClick={() => setPermSearch('')} style={{ border: 'none', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}>Clear</button>
                                                )}
                                            </div>
                                        </div>
                                        <div className="permission-edit-grid">
                                            {PERMISSION_KEYS.filter(key => key.toLowerCase().includes(permSearch.toLowerCase().trim())).map(key => {
                                                const enabled = !!editPerms[key];
                                                return (
                                                    <div key={key} className={`permission-toggle ${enabled ? 'enabled' : ''}`} onClick={() => togglePerm(key)} title={key.includes('quotation') ? 'Enabled for all active staff groups' : undefined}>
                                                        {enabled ? <Check size={14} /> : <X size={14} />}
                                                        <span>{key}{key.includes('quotation') ? ' · all active staff' : ''}</span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </motion.div>
                        );
                    })}
                    {filtered.length === 0 && <p style={{ textAlign: 'center', padding: '2rem', opacity: 0.5 }}>No user groups found.</p>}
                </motion.div>
            </div>
        </DashboardLayout>
    );
};

export default UserGroupList;
