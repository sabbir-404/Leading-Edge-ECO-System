import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDown, ChevronRight, Shield, CheckSquare, Square, Search, UserRound, Globe } from 'lucide-react';
import DashboardLayout from '../../components/DashboardLayout';
import {
    PERMISSION_GROUPS,
    PORTAL_SYNC_PERMISSION_KEY,
    MAKE_PORTAL_ACCESS_KEY,
    isPortalSyncEnabled,
    isAdminGroupName
} from '../../utils/permissionCatalog';
import '../Accounting/Masters/Masters.css';

const UserGroupCreate: React.FC = () => {
    const navigate = useNavigate();
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [permissions, setPermissions] = useState<Record<string, boolean>>({ read_quotation: true, write_quotation: true });
    const [portalSyncEnabled, setPortalSyncEnabled] = useState(false);
    const [existingGroupId, setExistingGroupId] = useState<number | null>(null);
    const [error, setError] = useState('');
    const [expandedCategories, setExpandedCategories] = useState<string[]>(['MAKE', 'Billing', 'Settings & Security']);
    const [permSearch, setPermSearch] = useState('');

    const togglePerm = (key: string) => {
        if (key === 'read_quotation' || key === 'write_quotation') return;
        setPermissions(p => ({ ...p, [key]: !p[key] }));
    };

    const toggleCategory = (category: string) => {
        if (expandedCategories.includes(category)) {
            setExpandedCategories(expandedCategories.filter(c => c !== category));
        } else {
            setExpandedCategories([...expandedCategories, category]);
        }
    };

    const selectAllInCategory = (category: string, value: boolean) => {
        const group = PERMISSION_GROUPS.find(g => g.category === category);
        if (!group) return;
        const newPerms = { ...permissions };
        group.perms.forEach(p => newPerms[p.key] = value);
        newPerms.read_quotation = true;
        newPerms.write_quotation = true;
        setPermissions(newPerms);
    };

    const selectAllGlobal = () => {
        const all: Record<string, boolean> = {};
        PERMISSION_GROUPS.forEach(g => {
            g.perms.forEach(p => all[p.key] = true);
        });
        all.read_quotation = true;
        all.write_quotation = true;
        setPermissions(all);
    };

    const clearAllGlobal = () => {
        setPermissions({ read_quotation: true, write_quotation: true });
    };

    // Baseline Salesman access for MAKE. Pricing, production, and designer-only
    // files remain explicitly excluded; the role can create requests and orders.
    const applySalesmanPreset = async () => {
        const makeGroup = PERMISSION_GROUPS.find(g => g.category === 'MAKE');
        if (!makeGroup) return;
        let next: Record<string, boolean> = { ...permissions };
        try {
            // The default Salesman group is seeded by the database migration.
            // If it exists, apply the preset as an edit instead of creating a duplicate.
            const groups = await (window.electron as any).getUserGroups({ requestingUserId: parseInt(localStorage.getItem('user_id') || '0') });
            const existing = (groups || []).find((group: any) => ['salesman', 'salesperson'].includes(String(group.name || '').toLowerCase()));
            if (existing) {
                const saved = typeof existing.permissions === 'string' ? JSON.parse(existing.permissions || '{}') : (existing.permissions || {});
                next = { ...saved };
                setPortalSyncEnabled(isPortalSyncEnabled(saved[PORTAL_SYNC_PERMISSION_KEY], true));
                setExistingGroupId(Number(existing.id));
            } else {
                setPortalSyncEnabled(true);
                setExistingGroupId(null);
            }
        } catch {
            setPortalSyncEnabled(true);
            setExistingGroupId(null);
        }
        makeGroup.perms.forEach(p => { next[p.key] = false; });
        next.read_quotation = true;
        next.write_quotation = true;
        [
            'read_make', 'write_make', 'read_make_catalog',
            'view_product_drawing', 'view_product_cost_price',
            'approve_make_order', 'read_make_costing_requests',
            'create_make_costing_request', 'place_order_from_costing_request',
            'make_record_payment', 'request_make_production_approval',
            'access_make_sales_portal'
        ].forEach(key => { next[key] = true; });
        setPermissions(next);
        setName('Salesman');
        setDescription('Salesman: quotations, own MAKE requests and orders, approvals, payment recording, and customer drawings. Cost prices are visible; sale prices, production blueprints, designer pricing, and production controls are restricted.');
        setExpandedCategories(['MAKE']);
    };

    const isCategoryAllSelected = (category: string) => {
        const group = PERMISSION_GROUPS.find(g => g.category === category);
        if (!group) return false;
        return group.perms.every(p => permissions[p.key]);
    };

    const isCategoryPartiallySelected = (category: string) => {
        const group = PERMISSION_GROUPS.find(g => g.category === category);
        if (!group) return false;
        const selectedCount = group.perms.filter(p => permissions[p.key]).length;
        return selectedCount > 0 && selectedCount < group.perms.length;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) { setError('Group name is required'); return; }
        try {
            const nextPermissions = {
                ...permissions,
                [PORTAL_SYNC_PERMISSION_KEY]: portalSyncEnabled,
                [MAKE_PORTAL_ACCESS_KEY]: isAdminGroupName(name) ? true : Boolean(permissions[MAKE_PORTAL_ACCESS_KEY])
            };
            // @ts-ignore
            if (existingGroupId !== null) {
                const result = await window.electron.updateUserGroup({ id: existingGroupId, name, description, permissions: nextPermissions });
                if (result?.websiteSync?.success === false) {
                    setError('Group saved, but portal member synchronization needs attention.');
                    return;
                }
            } else {
                const result = await window.electron.createUserGroup({ name, description, permissions: nextPermissions });
                if (result?.websiteSync?.success === false) {
                    if (result?.id) setExistingGroupId(Number(result.id));
                    setError('Group saved, but portal member synchronization needs attention.');
                    return;
                }
            }
            navigate('/users/groups');
        } catch (err: any) {
            setError(err.message || 'Failed to create group');
        }
    };

    // Filter permissions based on search query
    const filteredGroups = PERMISSION_GROUPS.map(group => {
        const query = permSearch.toLowerCase().trim();
        if (!query) return group;
        const matchesCategory = group.category.toLowerCase().includes(query) || group.desc.toLowerCase().includes(query);
        const filteredPerms = group.perms.filter(p =>
            p.label.toLowerCase().includes(query) || p.key.toLowerCase().includes(query)
        );
        if (matchesCategory) {
            return group;
        }
        if (filteredPerms.length > 0) {
            return { ...group, perms: filteredPerms };
        }
        return null;
    }).filter(Boolean) as typeof PERMISSION_GROUPS;

    return (
        <DashboardLayout title="Create User Group">
            <div className="masters-container" style={{ maxWidth: '900px', margin: '0 auto' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.5rem' }}>
                    <div style={{ background: 'rgba(99,102,241,0.1)', color: 'var(--accent-color)', padding: '10px', borderRadius: '10px' }}><Shield size={24} /></div>
                    <motion.h1 initial={{ opacity: 0 }} animate={{ opacity: 1 }} style={{ margin: 0, fontSize: '1.6rem', fontWeight: 700 }}>
                        {existingGroupId !== null ? 'Update Salesman Group' : 'Create User Group'}
                    </motion.h1>
                </div>

                {error && <div style={{ background: 'rgba(239,68,68,0.1)', color: '#ef4444', padding: '1rem', borderRadius: '10px', marginBottom: '1.5rem', fontWeight: 500 }}>{error}</div>}

                <form onSubmit={handleSubmit}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '1.5rem', marginBottom: '2rem', background: 'var(--card-bg)', padding: '1.5rem', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                        <div>
                            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: 600, fontSize: '0.95rem' }}>Group Name *</label>
                            <input value={name} onChange={e => setName(e.target.value)} required placeholder="e.g. Sales Team, Cashier" style={{ width: '100%', padding: '0.8rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.95rem', boxSizing: 'border-box' }} />
                        </div>
                        <div>
                            <label style={{ display: 'block', marginBottom: '0.5rem', fontWeight: 600, fontSize: '0.95rem' }}>Description</label>
                            <input value={description} onChange={e => setDescription(e.target.value)} placeholder="What this group does..." style={{ width: '100%', padding: '0.8rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.95rem', boxSizing: 'border-box' }} />
                        </div>
                    </div>

                    <div style={{ margin: '-0.75rem 0 1.5rem', padding: '1rem 1.25rem', border: '1px solid var(--border-color)', borderRadius: '12px', background: 'var(--card-bg)', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--accent-color)' }}>
                            <Globe size={15} /> Staff Portal &amp; MAKE Module Access
                        </div>
                        <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', cursor: 'pointer' }}>
                            <input type="checkbox" checked={portalSyncEnabled} onChange={e => setPortalSyncEnabled(e.target.checked)} style={{ marginTop: '0.2rem', accentColor: 'var(--accent-color)' }} />
                            <span>
                                <strong style={{ display: 'block', color: 'var(--text-primary)' }}>Sync members of this group to the Staff Portal</strong>
                                <span style={{ display: 'block', marginTop: '0.2rem', color: 'var(--text-secondary)', fontSize: '0.84rem' }}>When disabled, members keep their LE-SOFT accounts and records, but will not receive portal accounts or access. Existing portal records and quotations are retained.</span>
                            </span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', cursor: isAdminGroupName(name) ? 'not-allowed' : 'pointer', opacity: !portalSyncEnabled && !isAdminGroupName(name) ? 0.6 : 1 }}>
                            <input
                                type="checkbox"
                                checked={isAdminGroupName(name) ? true : Boolean(permissions[MAKE_PORTAL_ACCESS_KEY])}
                                disabled={isAdminGroupName(name) || !portalSyncEnabled}
                                onChange={e => setPermissions(prev => ({ ...prev, [MAKE_PORTAL_ACCESS_KEY]: e.target.checked }))}
                                style={{ marginTop: '0.2rem', accentColor: 'var(--accent-color)' }}
                            />
                            <span>
                                <strong style={{ display: 'block', color: 'var(--text-primary)' }}>
                                    Allow MAKE Portal Module Access
                                    {isAdminGroupName(name) && <span style={{ marginLeft: '8px', fontSize: '0.76rem', color: '#059669' }}>(Always enabled for Admin groups)</span>}
                                </strong>
                                <span style={{ display: 'block', marginTop: '0.2rem', color: 'var(--text-secondary)', fontSize: '0.84rem' }}>Allows members of this group to open the MAKE module in the Staff Portal. Individual order, payment, approval, pricing, and requisition permissions remain controlled separately in the matrix below.</span>
                            </span>
                        </label>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
                        <div>
                            <h3 style={{ margin: 0, fontWeight: 700, fontSize: '1.2rem' }}>Permission Matrix</h3>
                            <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Check the specific modules and actions this group can access.</p>
                        </div>
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            <button type="button" onClick={applySalesmanPreset} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', padding: '0.5rem 1rem', borderRadius: '8px', border: '1px solid var(--accent-color)', background: 'rgba(99,102,241,0.08)', color: 'var(--accent-color)', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}><UserRound size={16} /> Apply Salesman Permissions</button>
                            <button type="button" onClick={clearAllGlobal} style={{ padding: '0.5rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--card-bg)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>Clear All</button>
                            <button type="button" onClick={selectAllGlobal} style={{ padding: '0.5rem 1rem', borderRadius: '8px', border: 'none', background: 'var(--accent-color)', color: 'white', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>Select All Global</button>
                        </div>
                    </div>

                    {/* Live Search Input Box */}
                    <div style={{ marginBottom: '1.5rem', background: 'var(--card-bg)', padding: '0.75rem 1rem', borderRadius: '12px', border: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <Search size={18} style={{ color: 'var(--text-secondary)' }} />
                        <input
                            type="text"
                            placeholder="Search permissions by name, key, or category..."
                            value={permSearch}
                            onChange={(e) => setPermSearch(e.target.value)}
                            style={{ flex: 1, border: 'none', background: 'transparent', color: 'var(--text-primary)', fontSize: '0.95rem', outline: 'none' }}
                        />
                        {permSearch && (
                            <button type="button" onClick={() => setPermSearch('')} style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>Clear</button>
                        )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginBottom: '3rem' }}>
                        {filteredGroups.map(group => {
                            const isExpanded = permSearch.trim() !== '' || expandedCategories.includes(group.category);
                            const allSelected = isCategoryAllSelected(group.category);
                            const partialSelected = isCategoryPartiallySelected(group.category);

                            return (
                                <motion.div key={group.category} layout style={{ border: '1px solid var(--border-color)', borderRadius: '12px', background: 'var(--card-bg)', overflow: 'hidden' }}>
                                    {/* Accordion Header */}
                                    <div 
                                        style={{ display: 'flex', alignItems: 'center', padding: '1rem 1.25rem', cursor: 'pointer', background: isExpanded ? 'var(--hover-bg)' : 'transparent', transition: 'background 0.2s' }}
                                        onClick={() => toggleCategory(group.category)}
                                    >
                                        <div style={{ marginRight: '1rem', color: 'var(--text-secondary)' }}>
                                            {isExpanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                                        </div>
                                        <div style={{ flex: 1 }}>
                                            <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>{group.category}</h4>
                                            <p style={{ margin: '0.2rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{group.desc}</p>
                                        </div>
                                        <div 
                                            onClick={(e) => { e.stopPropagation(); selectAllInCategory(group.category, !allSelected); }}
                                            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: allSelected ? 'rgba(34, 197, 94, 0.1)' : 'var(--input-bg)', padding: '0.4rem 0.8rem', borderRadius: '6px', border: `1px solid ${allSelected ? '#22c55e' : 'var(--border-color)'}`, color: allSelected ? '#22c55e' : 'var(--text-primary)', cursor: 'pointer', transition: 'all 0.2s', fontWeight: 600, fontSize: '0.8rem' }}
                                        >
                                            {allSelected ? <CheckSquare size={16} /> : partialSelected ? <div style={{width: 12, height: 12, background: 'var(--accent-color)', borderRadius: 2}}/> : <Square size={16} opacity={0.5} />}
                                            {allSelected ? 'All Selected' : 'Select All'}
                                        </div>
                                    </div>

                                    {/* Accordion Body */}
                                    <AnimatePresence>
                                        {isExpanded && (
                                            <motion.div 
                                                initial={{ height: 0, opacity: 0 }} 
                                                animate={{ height: 'auto', opacity: 1 }} 
                                                exit={{ height: 0, opacity: 0 }}
                                                transition={{ duration: 0.2 }}
                                                style={{ borderTop: '1px solid var(--border-color)' }}
                                            >
                                                <div style={{ padding: '1.25rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '1rem' }}>
                                                    {group.perms.map(perm => (
                                                        <div 
                                                            key={perm.key} 
                                                            onClick={() => togglePerm(perm.key)}
                                                            style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.75rem', borderRadius: '8px', cursor: 'pointer', background: permissions[perm.key] ? 'rgba(99, 102, 241, 0.05)' : 'var(--input-bg)', border: `1px solid ${permissions[perm.key] ? 'var(--accent-color)' : 'var(--border-color)'}`, transition: 'all 0.15s' }}
                                                        >
                                                            <div style={{ width: '18px', height: '18px', borderRadius: '4px', border: `2px solid ${permissions[perm.key] ? 'var(--accent-color)' : 'var(--text-secondary)'}`, background: permissions[perm.key] ? 'var(--accent-color)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                                {permissions[perm.key] && <div style={{ width: 10, height: 10, background: 'white', clipPath: 'polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%)' }} />}
                                                            </div>
                                                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                <span style={{ fontSize: '0.9rem', fontWeight: permissions[perm.key] ? 600 : 500, color: permissions[perm.key] ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                                                                    {perm.label}
                                                                </span>
                                                                {(perm as any).desc && (
                                                                    <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.25 }}>
                                                                        {(perm as any).desc}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </motion.div>
                            );
                        })}
                    </div>

                    {/* Fixed Bottom Save Bar */}
                    <div style={{ position: 'sticky', bottom: '1rem', zIndex: 10, background: 'var(--bg-color)', padding: '1rem', borderRadius: '12px', border: '1px solid var(--border-color)', boxShadow: '0 -10px 40px rgba(0,0,0,0.1)', display: 'flex', justifyContent: 'flex-end', gap: '1rem' }}>
                        <button type="button" onClick={() => navigate('/users/groups')} style={{ padding: '0.75rem 2rem', background: 'var(--input-bg)', border: '1px solid var(--border-color)', borderRadius: '8px', cursor: 'pointer', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.95rem' }}>Cancel</button>
                        <motion.button type="submit" whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} style={{ padding: '0.75rem 2.5rem', background: 'var(--accent-color)', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 600, cursor: 'pointer', fontSize: '0.95rem', boxShadow: '0 4px 12px rgba(99, 102, 241, 0.3)' }}>
                            {existingGroupId !== null ? 'Update Salesman Group' : 'Save User Group'}
                        </motion.button>
                    </div>
                </form>
            </div>
        </DashboardLayout>
    );
};

export default UserGroupCreate;
