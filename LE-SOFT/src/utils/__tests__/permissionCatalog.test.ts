import { describe, it, expect } from 'vitest';
import {
  PERMISSION_GROUPS,
  PERMISSION_LABEL_MAP,
  PORTAL_SYNC_PERMISSION_KEY,
  MAKE_PORTAL_ACCESS_KEY,
  isPortalSyncEnabled,
  isAdminGroupName,
  hasMakePortalModuleAccess,
} from '../permissionCatalog';

describe('permissionCatalog — Desktop User Group & MAKE Portal Access Rules', () => {
  it('defines MAKE portal module access distinctly from granular MAKE actions', () => {
    expect(PERMISSION_LABEL_MAP[MAKE_PORTAL_ACCESS_KEY]).toBe('Access MAKE Module in Staff Portal');
    const allKeys = PERMISSION_GROUPS.flatMap((c) => c.perms.map((p) => p.key));
    expect(allKeys).toContain('access_make_sales_portal');
    expect(allKeys).toContain('approve_make_order');
    expect(allKeys).toContain('make_record_payment');
  });

  it('recognizes Super Admin and Admin group names accurately', () => {
    expect(isAdminGroupName('Super Admin')).toBe(true);
    expect(isAdminGroupName('superadmin')).toBe(true);
    expect(isAdminGroupName('Admin')).toBe(true);
    expect(isAdminGroupName('Administrator')).toBe(true);
    expect(isAdminGroupName('Sales Executive')).toBe(false);
    expect(isAdminGroupName('Accounts')).toBe(false);
  });

  it('grants Super Admin and Admin groups MAKE portal access when active and portal sync enabled', () => {
    expect(hasMakePortalModuleAccess({ name: 'Super Admin', permissions: {}, is_active: true })).toBe(true);
    expect(hasMakePortalModuleAccess({ name: 'Admin', permissions: { read_products: true }, is_active: true })).toBe(true);
    expect(hasMakePortalModuleAccess({ name: 'Administrator', permissions: {}, is_active: true })).toBe(true);
  });

  it('grants authorized MAKE group portal access via explicit access_make_sales_portal=true while keeping granular actions separate', () => {
    const perms = {
      [PORTAL_SYNC_PERMISSION_KEY]: true,
      [MAKE_PORTAL_ACCESS_KEY]: true,
      read_make: true,
      approve_make_order: false,
    };
    expect(hasMakePortalModuleAccess({ name: 'Sales Team', permissions: perms, is_active: true })).toBe(true);
    expect(perms.approve_make_order).toBe(false);
  });

  it('blocks unauthorized groups when access_make_sales_portal is explicitly false even if desktop MAKE perms exist', () => {
    const perms = {
      [PORTAL_SYNC_PERMISSION_KEY]: true,
      [MAKE_PORTAL_ACCESS_KEY]: false,
      read_make: true,
      write_make: true,
    };
    expect(hasMakePortalModuleAccess({ name: 'Desktop Factory Viewer', permissions: perms, is_active: true })).toBe(false);
  });

  it('blocks inactive groups or groups with portal sync disabled', () => {
    expect(
      hasMakePortalModuleAccess({
        name: 'Sales Team',
        permissions: { [MAKE_PORTAL_ACCESS_KEY]: true },
        is_active: false,
      })
    ).toBe(false);
    expect(
      hasMakePortalModuleAccess({
        name: 'Admin',
        permissions: { [PORTAL_SYNC_PERMISSION_KEY]: false, [MAKE_PORTAL_ACCESS_KEY]: true },
        is_active: true,
      })
    ).toBe(false);
    expect(isPortalSyncEnabled(false)).toBe(false);
    expect(isPortalSyncEnabled(undefined)).toBe(true);
  });

  it('preserves legacy fallback when access_make_sales_portal key is omitted', () => {
    expect(
      hasMakePortalModuleAccess({
        name: 'Legacy Sales',
        permissions: { read_make: true },
        is_active: true,
      })
    ).toBe(true);
    expect(
      hasMakePortalModuleAccess({
        name: 'Legacy Accounts',
        permissions: { read_accounts: true },
        is_active: true,
      })
    ).toBe(false);
  });
});
