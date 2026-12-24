import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Phase 11 — User Management ACL Fix & MAKE Product Parts Navigation', () => {
  const root = path.resolve(__dirname, '../..');

  it('Issue 1: get-users selects only nas_authenticated column-granted columns (excludes ungranted avatar_url/avatar_updated_at)', () => {
    const ipcSrc = fs.readFileSync(path.join(root, 'electron/ipc-handlers.ts'), 'utf8');
    const match = ipcSrc.match(/ipcMain\.handle\('get-users'[\s\S]*?\n    \}\);/);
    expect(match).not.toBeNull();
    const block = match![0];

    expect(block).toContain('requireSession()');
    const selectMatch = block.match(/\.select\('([^']+)'\)/);
    expect(selectMatch).not.toBeNull();
    const selectedCols = selectMatch![1].split(',').map((c) => c.trim());
    expect(selectedCols).toEqual([
      'id',
      'username',
      'full_name',
      'role',
      'email',
      'phone',
      'is_active',
      'created_at',
      'group_id',
    ]);
    expect(selectedCols).not.toContain('avatar_url');
    expect(selectedCols).not.toContain('avatar_updated_at');
    expect(selectedCols).not.toContain('password_hash');
    expect(block).toContain("throw new Error(formatRpcErrorMessage(error, 'Failed to load users.'))");
  });

  it('Issue 1: get-user-groups preserves auth guard and wraps PostgREST errors cleanly', () => {
    const ipcSrc = fs.readFileSync(path.join(root, 'electron/ipc-handlers.ts'), 'utf8');
    const match = ipcSrc.match(/ipcMain\.handle\('get-user-groups'[\s\S]*?\n    \}\);/);
    expect(match).not.toBeNull();
    const block = match![0];

    expect(block).toContain('requireSession()');
    expect(block).toContain("isSessionAdminOrSuper(session)");
    expect(block).toContain("throw new Error(formatRpcErrorMessage(error, 'Failed to load user groups.'))");
    expect(block).not.toContain('if (error) throw error;');
  });

  it('Issue 1: UserList distinguishes load errors from genuine empty results with Retry action', () => {
    const src = fs.readFileSync(path.join(root, 'src/pages/Users/UserList.tsx'), 'utf8');
    expect(src).toContain('const [loadError, setLoadError] = useState');
    expect(src).toContain('Array.isArray(usersData)');
    expect(src).toContain('Array.isArray(groupsData)');
    expect(src).toContain('Unable to load users and groups');
    expect(src).toContain('role="alert"');
    expect(src).toContain('Retry');
    expect(src).toContain('No users found.');
  });

  it('Issue 1: ActiveUsers shows truthful error banner on failure instead of silent empty state', () => {
    const src = fs.readFileSync(path.join(root, 'src/pages/Users/ActiveUsers.tsx'), 'utf8');
    expect(src).toContain('const [loadError, setLoadError] = useState');
    expect(src).toContain('Unable to load users');
    expect(src).toContain('role="alert"');
    expect(src).toContain('Retry');
  });

  it('Issue 2: MakeProductParts wraps both normal and access-restricted views in DashboardLayout', () => {
    const src = fs.readFileSync(path.join(root, 'src/pages/Make/MakeProductParts.tsx'), 'utf8');
    expect(src).toContain("import DashboardLayout from '../../components/DashboardLayout';");
    const openTags = (src.match(/<DashboardLayout title="Product Parts">/g) || []).length;
    const closeTags = (src.match(/<\/DashboardLayout>/g) || []).length;
    expect(openTags).toBe(2);
    expect(closeTags).toBe(2);
    expect(src).toContain('Access Restricted');
  });

  it('Issue 2: DashboardLayout registers /make/product-parts under MAKE and auto-expands parent menu on direct load/refresh', () => {
    const src = fs.readFileSync(path.join(root, 'src/components/DashboardLayout.tsx'), 'utf8');
    expect(src).toContain("path: '/make/product-parts'");
    expect(src).toContain("canViewProductParts()");
    expect(src).toContain('setExpandedMenus');
    expect(src).toContain('location.pathname.startsWith(item.path + \'/\')');
  });
});
