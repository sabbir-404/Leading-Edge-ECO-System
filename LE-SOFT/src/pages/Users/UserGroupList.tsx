import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Trash2, Shield, Edit2, Check, X, Power, Globe } from 'lucide-react';
import { motion } from 'framer-motion';
import DashboardLayout from '../../components/DashboardLayout';
import { sanitizeUiError } from '../../utils/userError';
import {
    PERMISSION_GROUPS,
    PERMISSION_LABEL_MAP,
    PORTAL_SYNC_PERMISSION_KEY,
    MAKE_PORTAL_ACCESS_KEY,
    isPortalSyncEnabled,
    isAdminGroupName,
    hasMakePortalModuleAccess
} from '../../utils/permissionCatalog';
import '../Accounting/Masters/Masters.css';
import './Users.css';

const UserGroupList: React.FC = () => {
    const navigate = useNavigate();
    const [groups, setGroups] = useState<any[]>([]);
    const [search, setSearch] = useState('');
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editPerms, setEditPerms] = useState<Record<string, any>>({});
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
        let parsed: Record<string, any> = {};
        if (typeof p === 'object' && p !== null) parsed = { ...p };
        else if (typeof p === 'string') { try { parsed = JSON.parse(p || '{}'); } catch { parsed = {}; } }
        const makeModuleEnabled = hasMakePortalModuleAccess({
            name: group.name,
            is_active: true,
            permissions: { ...parsed, [PORTAL_SYNC_PERMISSION_KEY]: true }
        });
        setEditPerms({
            ...parsed,
            read_quotation: true,
            write_quotation: true,
            [MAKE_PORTAL_ACCESS_KEY]: Object.prototype.hasOwnProperty.call(parsed, MAKE_PORTAL_ACCESS_KEY)
                ? Boolean(parsed[MAKE_PORTAL_ACCESS_KEY])
                : makeModuleEnabled
        });
        setEditPortalSyncEnabled(isPortalSyncEnabled(parsed[PORTAL_SYNC_PERMISSION_KEY], true));
        setEditDescription(group.description || '');
        setPermSearch('');
    };

    const saveEdit = async (group: any) => {
        try {
            const adminGroup = isAdminGroupName(group.name);
            const nextPermissions = {
                ...editPerms,
                [PORTAL_SYNC_PERMISSION_KEY]: editPortalSyncEnabled,
                [MAKE_PORTAL_ACCESS_KEY]: adminGroup ? true : Boolean(editPerms[MAKE_PORTAL_ACCESS_KEY])
            };
            // @ts-ignore
            const result = await window.electron.updateUserGroup({
                ...group,
                description: editDescription.trim(),
                permissions: nextPermissions
            });
            setEditingId(null);
            setEditDescription('');
            setPermSearch('');
            const issues = [
                result?.websiteSync?.success === false ? 'portal sync needs attention' : '',
            ].filter(Boolean);
            setSyncNotice(issues.length ? 'Group saved, but portal synchronization needs attention.' : (result?.websiteSync?.message || 'Group settings saved and portal members synchronized.'));
            fetchGroups();
        } catch (error: any) {
            setSyncNotice(`Group was not saved: ${sanitizeUiError(error, 'please try again shortly.')}`);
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
                        <p>Manage role templates, Staff Portal module access (including MAKE), and granular action permissions for each department.</p>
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
                        const portalSyncOn = isPortalSyncEnabled(group.permissions?.[PORTAL_SYNC_PERMISSION_KEY], true);
                        const makePortalOn = hasMakePortalModuleAccess(group);
                        const adminGroup = isAdminGroupName(group.name);
                        const query = permSearch.toLowerCase().trim();

                        return (
                            <motion.div key={group.id} className={`group-card ${group.is_active === false ? 'disabled' : ''}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}>
                                <div className="group-card-header">
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div className="group-name" style={{ flexWrap: 'wrap' }}>
                                            <Shield size={17} style={{ color: 'var(--accent-color)' }} />
                                            {group.name}
                                            <span className={`group-status ${group.is_active === false ? 'inactive' : 'active'}`}>
                                                {group.is_active === false ? 'Disabled' : 'Active'}
                                            </span>
                                            <span className={`group-status ${portalSyncOn ? 'active' : 'inactive'}`}>
                                                {portalSyncOn ? 'Portal sync on' : 'Portal sync off'}
                                            </span>
                                            <span className={`group-status ${makePortalOn ? 'active' : 'inactive'}`} title="Controls whether members of this group can open the MAKE module in the Staff Portal">
                                                {makePortalOn ? 'MAKE Portal: Enabled' : 'MAKE Portal: Restricted'}
                                            </span>
                                        </div>
                                        {isEditing ? (
                                            <>
                                                <textarea
                                                    className="group-description-input"
                                                    value={editDescription}
                                                    onChange={e => setEditDescription(e.target.value)}
                                                    placeholder="Describe this user group..."
                                                    rows={2}
                                                />
                                                <div style={{ marginTop: '0.85rem', padding: '0.9rem 1rem', borderRadius: '10px', border: '1px solid var(--border-color)', background: 'var(--bg-secondary)', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--accent-color)' }}>
                                                        <Globe size={14} /> Staff Portal &amp; MAKE Module Access
                                                    </div>
                                                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', color: 'var(--text-primary)', cursor: 'pointer' }}>
                                                        <input type="checkbox" checked={editPortalSyncEnabled} onChange={e => setEditPortalSyncEnabled(e.target.checked)} style={{ marginTop: '0.2rem', accentColor: 'var(--accent-color)' }} />
                                                        <span>
                                                            <strong>Sync group members to the Staff Portal</strong>
                                                            <small style={{ display: 'block', marginTop: '0.15rem', color: 'var(--text-secondary)' }}>Turning this off preserves accounts and quotations, but disables members&apos; portal sign-in.</small>
                                                        </span>
                                                    </label>
                                                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', color: 'var(--text-primary)', cursor: adminGroup ? 'not-allowed' : 'pointer', opacity: !editPortalSyncEnabled && !adminGroup ? 0.6 : 1 }}>
                                                        <input
                                                            type="checkbox"
                                                            checked={adminGroup ? true : Boolean(editPerms[MAKE_PORTAL_ACCESS_KEY])}
                                                            disabled={adminGroup || !editPortalSyncEnabled}
                                                            onChange={e => setEditPerms((prev: any) => ({ ...prev, [MAKE_PORTAL_ACCESS_KEY]: e.target.checked }))}
                                                            style={{ marginTop: '0.2rem', accentColor: 'var(--accent-color)' }}
                                                        />
                                                        <span>
                                                            <strong>Allow MAKE Portal Module Access</strong>
                                                            {adminGroup && <span style={{ marginLeft: '6px', fontSize: '0.72rem', fontWeight: 700, color: '#059669' }}>(Always enabled for Admin groups)</span>}
                                                            <small style={{ display: 'block', marginTop: '0.15rem', color: 'var(--text-secondary)' }}>
                                                                Lets members open the MAKE module in the Staff Portal. Individual MAKE actions (placing orders, recording payments, approvals, pricing, requisitions) stay controlled separately below.
                                                            </small>
                                                        </span>
                                                    </label>
                                                </div>
                                            </>
                                        ) : (
                                            <p className="group-description">{group.description || 'No description provided.'}</p>
                                        )}
                                    </div>
                                    <div className="group-actions">
                                        {isEditing ? (
                                            <>
                                                <button className="icon-btn" onClick={() => saveEdit(group)} title="Save group permissions"><Check size={16} /></button>
                                                <button className="icon-btn danger" onClick={() => { setEditingId(null); setEditDescription(''); setPermSearch(''); }} title="Cancel"><X size={16} /></button>
                                            </>
                                        ) : (
                                            <>
                                                <button className="icon-btn" onClick={() => startEdit(group)} title="Edit group permissions" aria-label="Edit group"><Edit2 size={16} /></button>
                                                <button className={`icon-btn ${group.is_active === false ? 'success' : 'warning'}`} onClick={() => toggleGroupActive(group)} title={group.is_active === false ? 'Enable group' : 'Disable group'} aria-label={group.is_active === false ? 'Enable group' : 'Disable group'}><Power size={16} /></button>
                                                <button className="icon-btn danger" onClick={() => handleDelete(group.id)} title="Delete group" aria-label="Delete group"><Trash2 size={16} /></button>
                                            </>
                                        )}
                                    </div>
                                </div>

                                {!isEditing ? (
                                    <div className="permission-summary">
                                        {activePerms.slice(0, 7).map(key => (
                                            <span key={key} className="permission-pill" title={key}>
                                                {PERMISSION_LABEL_MAP[key] || key}
                                            </span>
                                        ))}
                                        {activePerms.length > 7 && <span className="permission-pill muted">+{activePerms.length - 7} more</span>}
                                        {activePerms.length === 0 && <span className="permission-pill muted">No permissions</span>}
                                    </div>
                                ) : (
                                    <div style={{ marginTop: '0.85rem' }}>
                                        <div style={{ marginBottom: '0.85rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--input-bg)', border: '1px solid var(--border-color)', borderRadius: '6px', padding: '0.45rem 0.8rem' }}>
                                                <Search size={14} style={{ color: 'var(--text-secondary)' }} />
                                                <input
                                                    placeholder="Search permissions by label, category, or key (e.g. MAKE, payment, approval)..."
                                                    value={permSearch}
                                                    onChange={e => setPermSearch(e.target.value)}
                                                    style={{ border: 'none', background: 'transparent', color: 'var(--text-primary)', fontSize: '0.85rem', outline: 'none', width: '100%' }}
                                                />
                                                {permSearch && (
                                                    <button type="button" onClick={() => setPermSearch('')} style={{ border: 'none', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}>Clear</button>
                                                )}
                                            </div>
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                                            {PERMISSION_GROUPS.map(cat => {
                                                const matchedPerms = !query
                                                    ? cat.perms
                                                    : (cat.category.toLowerCase().includes(query) || cat.desc.toLowerCase().includes(query)
                                                        ? cat.perms
                                                        : cat.perms.filter(p =>
                                                            p.label.toLowerCase().includes(query)
                                                            || p.key.toLowerCase().includes(query)
                                                            || (p.desc || '').toLowerCase().includes(query)
                                                        ));
                                                if (!matchedPerms.length) return null;
                                                return (
                                                    <div key={cat.category} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.75rem', background: 'var(--bg-secondary)' }}>
                                                        <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                            <span>{cat.category}</span>
                                                            <span style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--text-secondary)' }}>{cat.desc}</span>
                                                        </div>
                                                        <div className="permission-edit-grid">
                                                            {matchedPerms.map(perm => {
                                                                const enabled = perm.key === MAKE_PORTAL_ACCESS_KEY && adminGroup ? true : !!editPerms[perm.key];
                                                                const locked = perm.key === 'read_quotation' || perm.key === 'write_quotation' || (perm.key === MAKE_PORTAL_ACCESS_KEY && adminGroup);
                                                                return (
                                                                    <div
                                                                        key={perm.key}
                                                                        className={`permission-toggle ${enabled ? 'enabled' : ''}`}
                                                                        onClick={() => !locked && togglePerm(perm.key)}
                                                                        title={perm.desc || perm.key}
                                                                        style={locked ? { opacity: 0.85, cursor: 'default' } : undefined}
                                                                    >
                                                                        {enabled ? <Check size={14} style={{ flexShrink: 0 }} /> : <X size={14} style={{ flexShrink: 0 }} />}
                                                                        <span>{perm.label}</span>
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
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
