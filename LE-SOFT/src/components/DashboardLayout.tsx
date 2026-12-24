import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Database,
  FileText,
  BarChart2,
  Settings,
  LogOut,
  Menu,
  X,
  ChevronRight,
  ChevronDown,
  Users,
  Globe,
  ShoppingCart,
  Package,
  FolderTree,
  Briefcase,
  ImageIcon,
  Mail,
  History,
  Clock,
  Loader2,
  User,
  Lock,
  Shield,
  Edit,
  Bell,
  Hammer,
  ClipboardList,
  Truck,
  ClipboardCheck,
  Target,
  Calendar,
  ShieldAlert,
  ArrowLeftRight,
  BookOpen,
  Layers,
  Scale,
  Warehouse,
  PackageMinus,
  FolderOpen
} from 'lucide-react';
import { canViewProductParts } from '../utils/permissions';
import { motion, AnimatePresence } from 'framer-motion';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { resolveDesktopNotificationTarget } from '../utils/notificationRouting';
import { resolveImageSrc } from '../utils/imageSrc';
import logoBlack from '../assets/logo-black.png';
import logoWhite from '../assets/logo-white.png';
import '../pages/Dashboard/Dashboard.css';
import { useNetwork } from '../context/NetworkContext';

interface DashboardLayoutProps {
    children: React.ReactNode;
    title: string;
}

const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children, title }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { theme } = useTheme();
  const { showToast } = useToast();
  const { isOnline } = useNetwork();
  const [isMobileViewport, setIsMobileViewport] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches);
  const [isSidebarOpen, setSidebarOpen] = useState(() => !(typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 768px)').matches));
  const [expandedMenus, setExpandedMenus] = useState<string[]>([]);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [appActivity, setAppActivity] = useState<{ pendingCount: number; label: string; startedAt: number | null }>({ pendingCount: 0, label: '', startedAt: null });
  const [showAppActivity, setShowAppActivity] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const profileTriggerRef = useRef<HTMLButtonElement>(null);

  const rawRole = (localStorage.getItem('user_role') || '').trim();
  const userRole = (!rawRole || rawRole === 'undefined' || rawRole === 'null') ? 'admin' : rawRole.toLowerCase();
  const rawUserName = (localStorage.getItem('user_name') || '').trim();
  const userName = (!rawUserName || rawUserName === 'undefined' || rawUserName === 'null') ? 'Admin' : rawUserName;
  const userId = parseInt(localStorage.getItem('user_id') || '0');
  const licenseWarning = localStorage.getItem('license_warning');
  const [userAvatarUrl, setUserAvatarUrl] = useState<string>(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') || '{}');
      return u?.avatar_url || localStorage.getItem('user_avatar_url') || '';
    } catch { return localStorage.getItem('user_avatar_url') || ''; }
  });

  useEffect(() => {
    const syncAvatar = () => {
      try {
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        setUserAvatarUrl(u?.avatar_url || localStorage.getItem('user_avatar_url') || '');
      } catch {
        setUserAvatarUrl(localStorage.getItem('user_avatar_url') || '');
      }
    };
    window.addEventListener('le-profile-avatar-updated', syncAvatar);
    window.addEventListener('storage', syncAvatar);
    return () => {
      window.removeEventListener('le-profile-avatar-updated', syncAvatar);
      window.removeEventListener('storage', syncAvatar);
    };
  }, []);
  
  // Parse permissions from localStorage
  let userPermissions: Record<string, boolean> = {};
  try {
      userPermissions = JSON.parse(localStorage.getItem('user_permissions') || '{}');
  } catch (e) {
      userPermissions = {};
  }

  const hasPermission = (key: string) => {
      const lowerRole = (userRole || '').toLowerCase();
      const lowerName = (userName || '').toLowerCase();
      if (!lowerRole || lowerRole === 'superadmin' || lowerRole === 'admin' || lowerRole === 'manager' || lowerRole === 'undefined' || lowerName === 'admin') return true;
      return Object.keys(userPermissions).length === 0 ? true : !!userPermissions[key];
  };

  // Notification state
  const [notifications, setNotifications] = useState<any[]>([]);
  const [showNotifDropdown, setShowNotifDropdown] = useState(false);
  const [selectedNotification, setSelectedNotification] = useState<any | null>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n: any) => !n.is_read).length;

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 768px)');
    const updateViewport = (event: MediaQueryListEvent | MediaQueryList) => {
      setIsMobileViewport(event.matches);
      setSidebarOpen(!event.matches);
    };
    updateViewport(media);
    media.addEventListener?.('change', updateViewport as (event: MediaQueryListEvent) => void);
    return () => media.removeEventListener?.('change', updateViewport as (event: MediaQueryListEvent) => void);
  }, []);

  // Live clock
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Escape closes the notification preview and account menu. The dropdown
  // retains its original outside-click close behavior.
  useEffect(() => {
    if (!selectedNotification && !showProfileMenu) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (selectedNotification) setSelectedNotification(null);
      else setShowProfileMenu(false);
      if (selectedNotification) notifRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
      else profileTriggerRef.current?.focus();
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [selectedNotification, showProfileMenu]);

  useEffect(() => window.electron?.onAppActivity?.(setAppActivity), []);
  useEffect(() => {
    if (!appActivity.pendingCount || !appActivity.startedAt) {
      setShowAppActivity(false);
      return;
    }
    const timer = window.setTimeout(() => setShowAppActivity(true), Math.max(0, 220 - (Date.now() - appActivity.startedAt)));
    return () => window.clearTimeout(timer);
  }, [appActivity.pendingCount, appActivity.startedAt]);

  // Close profile dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setShowProfileMenu(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setShowNotifDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fetch notifications
  useEffect(() => {
    const fetchNotifs = async () => {
      try {
        // @ts-ignore
        const data = await window.electron.getNotifications(userId);
        setNotifications(data || []);
      } catch { }
    };
    fetchNotifs();
    const interval = setInterval(fetchNotifs, 30000);
    return () => clearInterval(interval);
  }, [userId]);

  const openNotification = useCallback(async (notification: any) => {
    if (!notification?.id) return;
    if (!notification.is_read) {
      try {
        // @ts-ignore
        await window.electron.markNotificationRead(notification.id);
        setNotifications(prev => prev.map(p => p.id === notification.id ? { ...p, is_read: 1 } : p));
      } catch { }
    }
    setShowNotifDropdown(false);
    const dest = resolveDesktopNotificationTarget(notification, { role: userRole, permissions: userPermissions });
    if (dest.actionable) {
      if (!dest.authorized) {
        showToast(dest.deniedReason || 'You do not have permission to open this record.', 'warning');
        return;
      }
      if (dest.path) {
        navigate(dest.path);
        return;
      }
    }
    setSelectedNotification(notification);
  }, [navigate, showToast, userRole, JSON.stringify(userPermissions)]);

  // Auto-expand submenu based on current route (including sub-item paths)
  useEffect(() => {
    navItems.forEach(item => {
      if (item.subItems) {
        const isParentMatch = location.pathname.startsWith(item.path);
        const isSubMatch = item.subItems.some((sub: any) => location.pathname === sub.path || location.pathname.startsWith(sub.path + '/'));
        if (isParentMatch || isSubMatch) {
          setExpandedMenus(prev => prev.includes(item.label) ? prev : [...prev, item.label]);
        }
      }
    });
  }, [location.pathname]);

  const handleLogout = useCallback(() => {
    const keepKeys = ['app_license_key', 'barcode_sticker_size', 'barcode_printer', 'auto_logout_enabled', 'auto_logout_minutes', 'theme'];
    const keysToKeep = Object.keys(localStorage).filter((key) => keepKeys.includes(key) || key.startsWith('print_page_size_')).reduce((acc, key) => {
      const val = localStorage.getItem(key);
      if (val !== null) acc[key] = val;
      return acc;
    }, {} as Record<string, string>);

    localStorage.clear();
    sessionStorage.clear();

    Object.entries(keysToKeep).forEach(([k, v]) => localStorage.setItem(k, v));
    
    // Also notify main process if needed
    if ((window as any).electron?.clearSession) {
      (window as any).electron.clearSession();
    }
    
    navigate('/');
  }, [navigate]);

  const navItems = useMemo(() => [
    { icon: <LayoutDashboard size={20} />, label: 'Overview', path: '/dashboard' },
    ...(hasPermission('read_bill') || hasPermission('write_bill') || hasPermission('alter_bill') ? [{ 
      icon: <ShoppingCart size={20} />, 
      label: 'Billing / POS', 
      path: '/billing',
      subItems: [
        ...(hasPermission('write_bill') ? [{ icon: <FileText size={18} />, label: 'New Bill', path: '/billing' }] : []),
        ...(hasPermission('read_bill') ? [{ icon: <History size={18} />, label: 'Bill History', path: '/billing/history' }] : []),
        ...(hasPermission('alter_bill') ? [{ icon: <Edit size={18} />, label: 'Alter Bill', path: '/billing/alter' }] : []),
        ...(hasPermission('approve_bill') ? [{ icon: <ClipboardCheck size={18} />, label: 'Pending Approvals', path: '/billing/pending-approvals' }] : []),
        ...(hasPermission('view_customer_ledger') ? [{ icon: <FileText size={18} />, label: 'Customer Ledger', path: '/crm/ledger' }] : []),
        ...(hasPermission('initiate_exchange') ? [{ icon: <ArrowLeftRight size={18} />, label: 'Exchanges', path: '/crm/exchanges' }] : []),
        ...(hasPermission('read_customer') || hasPermission('write_customer') ? [
            { icon: <Users size={18} />, label: 'CRM Directory', path: '/billing/crm/directory' },
            { icon: <Target size={18} />, label: 'CRM Progress', path: '/billing/crm/progress' },
        ] : []),
      ]
    }] : []),
    { icon: <FileText size={20} />, label: 'Quotations', path: '/quotations' },
    ...(hasPermission('read_group') || hasPermission('read_ledger') || hasPermission('read_stock_items') || hasPermission('read_purchase_requisition') ? [{
      icon: <Database size={20} />,
      label: 'Masters',
      path: '/masters',
      subItems: [
        { icon: <FolderTree size={18} />, label: 'Account Groups',   path: '/masters/groups' },
        { icon: <BookOpen size={18} />,   label: 'Ledgers',           path: '/masters/ledgers' },
        { icon: <FileText size={18} />,   label: 'Voucher Types',     path: '/masters/voucher-types' },
        { icon: <Package size={18} />,    label: 'Products',          path: '/masters/products' },
        ...(hasPermission('manage_product_model_rules') ? [{ icon: <Target size={18} />, label: 'Product Model Rules', path: '/masters/product-model-rules' }] : []),
        ...(hasPermission('manage_product_attributes') ? [{ icon: <ClipboardCheck size={18} />, label: 'Product Attributes', path: '/masters/product-attributes' }] : []),
        ...(hasPermission('read_damaged_goods') ? [{ icon: <PackageMinus size={18} />, label: 'Damaged Goods', path: '/masters/damaged-goods' }] : []),
        { icon: <Layers size={18} />,     label: 'Stock Groups',      path: '/masters/stock-groups' },
        { icon: <Scale size={18} />,      label: 'Units',             path: '/masters/units' },
        { icon: <Warehouse size={18} />,  label: 'Godowns',           path: '/masters/godowns' },
        { icon: <Truck size={18} />,      label: 'Suppliers',         path: '/masters/suppliers' },
        ...(hasPermission('read_purchase_requisition') ? [{ icon: <ClipboardList size={18} />, label: 'Purchase Requisitions', path: '/masters/purchase-requisitions' }] : []),
      ]
    }] : []),
    ...(hasPermission('read_accounts') || hasPermission('write_accounts') ? [{ icon: <FileText size={20} />, label: 'Vouchers', path: '/vouchers' }] : []),
    ...(hasPermission('read_accounts') ? [{ icon: <BarChart2 size={20} />, label: 'Reports', path: '/reports' }] : []),
    ...(hasPermission('manage_users') || hasPermission('manage_groups') ? [{ 
      icon: <Users size={20} />, 
      label: 'Users', 
      path: '/users',
      subItems: [
        ...(hasPermission('manage_users') ? [{ icon: <User size={18} />, label: 'User List', path: '/users' }] : []),
        ...(hasPermission('manage_sessions') ? [{ icon: <ShieldAlert size={18} />, label: 'Active Sessions', path: '/users/active' }] : []),
        ...(hasPermission('manage_groups') ? [{ icon: <Lock size={18} />, label: 'User Groups', path: '/users/groups' }] : []),
        ...(hasPermission('manage_permissions') ? [{ icon: <Shield size={18} />, label: 'Permission Levels', path: '/users/permissions' }] : []),
      ]
    }] : []),
    ...(hasPermission('read_hrm') || hasPermission('write_hrm') ? [{ 
      icon: <Users size={20} />, 
      label: 'HRM', 
      path: '/hrm',
      subItems: [
        { icon: <LayoutDashboard size={18} />, label: 'Overview', path: '/hrm' },
        { icon: <Users size={18} />, label: 'Employees', path: '/hrm/employees' },
        { icon: <Calendar size={18} />, label: 'Attendance', path: '/hrm/attendance' },
        ...(hasPermission('approve_leave') ? [{ icon: <Clock size={18} />, label: 'Leave Requests', path: '/hrm/leaves' }] : []),
        ...(hasPermission('view_payroll') ? [{ icon: <FileText size={18} />, label: 'Payroll', path: '/hrm/payroll' }] : []),
        { icon: <Calendar size={18} />, label: 'Holidays', path: '/hrm/holidays' },
      ]
    }] : []),
    ...(['read_make', 'write_make', 'read_make_catalog', 'write_make_catalog', 'read_make_costing_requests', 'read_all_make_costing_requests', 'create_make_costing_request', 'price_make_costing_request', 'create_make_orders', 'approve_make_order', 'update_production_status', 'view_customer_ledger'].some(permission => hasPermission(permission)) ? [{
      icon: <Hammer size={20} />, 
      label: 'MAKE', 
      path: '/make',
      subItems: [
        { icon: <LayoutDashboard size={18} />, label: 'Overview', path: '/make/dashboard' },
        ...(hasPermission('write_make') ? [{ icon: <ClipboardList size={18} />, label: 'Place Order', path: '/make/place-order', subItems: [
          { icon: <ClipboardList size={18} />, label: 'New Order', path: '/make/place-order' },
          { icon: <FolderOpen size={18} />, label: 'Drafts', path: '/make/place-order/drafts' }
        ] }] : []),
        ...(hasPermission('read_make_catalog') || hasPermission('write_make_catalog') ? [{ icon: <Package size={18} />, label: 'Product Catalog', path: '/make/products' }] : []),
        ...((hasPermission('read_make') || hasPermission('write_make') || hasPermission('read_make_catalog') || hasPermission('read_make_costing_requests') || hasPermission('create_make_costing_request')) ? [{ icon: <FileText size={18} />, label: 'Requestion', path: '/make/requestion', subItems: [
          { icon: <FileText size={18} />, label: 'Requestions', path: '/make/requestion' },
          ...(hasPermission('write_make_catalog') ? [{ icon: <Clock size={18} />, label: 'Requests to Process', path: '/make/requestion/process' }] : [])
        ] }] : []),
        ...(['read_make', 'write_make', 'create_make_orders', 'approve_make_order', 'update_production_status'].some(permission => hasPermission(permission)) ? [{ icon: <Clock size={18} />, label: 'Track Orders', path: '/make/track' }] : []),
        ...(canViewProductParts() ? [{ icon: <Layers size={18} />, label: 'Product Parts', path: '/make/product-parts' }] : []),
        ...(hasPermission('view_customer_ledger') ? [{ icon: <FileText size={18} />, label: 'Customer Ledger', path: '/make/customer-ledger' }] : []),
      ]
    }] : []),
    ...(hasPermission('read_email') || hasPermission('write_email') ? [{
      icon: <Mail size={20} />,
      label: 'Email',
      path: '/email',
    }] : []),
    ...(hasPermission('manage_shipping') ? [{
      icon: <Truck size={20} />,
      label: 'Shipping',
      path: '/shipping',
    }] : []),
    ...(hasPermission('manage_website') ? [{ 
      icon: <Globe size={20} />, 
      label: 'Website', 
      path: '/website',
      subItems: [
        { icon: <LayoutDashboard size={18} />, label: 'Dashboard', path: '/website' },
        { icon: <Package size={18} />, label: 'Products', path: '/website/products' },
        { icon: <ShoppingCart size={18} />, label: 'Orders', path: '/website/orders' },
        { icon: <FolderTree size={18} />, label: 'Categories', path: '/website/categories' },
        { icon: <Briefcase size={18} />, label: 'Projects', path: '/website/projects' },
        { icon: <FileText size={18} />, label: 'Pages', path: '/website/pages' },
        { icon: <ImageIcon size={18} />, label: 'Media', path: '/website/media' },
        { icon: <Mail size={18} />, label: 'Newsletter', path: '/website/newsletter' },
        { icon: <Settings size={18} />, label: 'Settings', path: '/website/settings' },
      ]
    }] : []),
    { icon: <BookOpen size={20} />, label: 'Tutorial', path: '/tutorial' },
    ...(hasPermission('manage_settings') ? [{ icon: <Settings size={20} />, label: 'Settings', path: '/settings' }] : [{ icon: <Settings size={20} />, label: 'Settings', path: '/settings' }]),
  ], [userRole, JSON.stringify(userPermissions)]);

  // Auto-expand the parent menu group for the active route (e.g. MAKE on /make/product-parts)
  // so refreshes and direct navigation always reveal the active submenu item.
  useEffect(() => {
    const activeParents = navItems
      .filter((item: any) => item.subItems && (
        location.pathname.startsWith(item.path + '/') ||
        item.subItems.some((sub: any) => location.pathname === sub.path || location.pathname.startsWith(sub.path + '/'))
      ))
      .map((item: any) => item.label);
    if (activeParents.length === 0) return;
    setExpandedMenus(prev => {
      const missing = activeParents.filter((label: string) => !prev.includes(label));
      return missing.length > 0 ? [...prev, ...missing] : prev;
    });
  }, [location.pathname, navItems]);

  const handleNavClick = (item: any) => {
    if (item.subItems) {
      if (!isSidebarOpen) setSidebarOpen(true);
      // Toggle sub-menu expansion
      setExpandedMenus(prev =>
        prev.includes(item.label)
          ? prev.filter(l => l !== item.label)
          : [...prev, item.label]
      );
      // Also navigate to the parent path if one is defined
      if (item.path) {
        navigate(item.path);
      }
    } else {
      navigate(item.path);
    }
    if (isMobileViewport) setSidebarOpen(false);
  };

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
  };

  const formatDate = (date: Date) => {
    return date.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
  };

  return (
    <div className={`dashboard-container ${theme}`}>
      {/* Mobile Overlay */}
      <AnimatePresence>
        {isMobileViewport && isSidebarOpen && (
          <motion.div
            className="sidebar-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setSidebarOpen(false)}
          />
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <motion.div
        className={`sidebar ${isSidebarOpen ? 'sidebar-open' : 'sidebar-collapsed'}`}
        animate={{ width: isSidebarOpen ? 256 : 80 }}
        transition={{ duration: 0.22, ease: 'easeOut' }}
      >
        <div className="sidebar-header">
          {isSidebarOpen ? (
            <img 
              src={theme === 'dark' ? logoWhite : logoBlack} 
              alt="Leading Edge" 
              style={{ height: '32px', objectFit: 'contain' }} 
            />
          ) : (
            <span className="logo-text">LE</span>
          )}
          <button className="toggle-btn" onClick={() => setSidebarOpen(!isSidebarOpen)}>
            {isSidebarOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>

        <nav className="sidebar-nav">
          {navItems.map((item, index) => {
            const isActive = item.subItems 
              ? (location.pathname.startsWith(item.path) || item.subItems.some((sub: any) => location.pathname === sub.path || location.pathname.startsWith(sub.path + '/')))
              : location.pathname === item.path;
            const isExpanded = expandedMenus.includes(item.label);
            
            return (
                <div key={index} className={item.label === 'Settings' ? 'nav-group-settings' : undefined}>
                <div
                  className={`nav-item ${isActive && !item.subItems ? 'active' : ''}`}
                  onClick={() => handleNavClick(item)}
                  style={{ 
                    backgroundColor: isActive && !item.subItems ? 'var(--hover-bg)' : 'transparent',
                    justifyContent: isSidebarOpen ? 'flex-start' : 'center',
                    cursor: 'pointer'
                  }}
                >
                  <div className="nav-icon" style={{ color: isActive ? 'var(--accent-color)' : 'inherit' }}>{item.icon}</div>
                  {isSidebarOpen && (
                    <>
                      <span className="nav-label" style={{ flex: 1, color: isActive ? 'var(--accent-color)' : 'inherit' }}>{item.label}</span>
                      {item.subItems ? (
                        isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />
                      ) : (
                         isActive && <ChevronRight size={16} className="nav-arrow" style={{ opacity: 1, color: 'var(--accent-color)' }} />
                      )}
                    </>
                  )}
                </div>

                {/* Submenu — stays open until manually closed */}
                <AnimatePresence>
                  {isSidebarOpen && item.subItems && isExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      style={{ overflow: 'hidden' }}
                    >
                      {item.subItems.map((sub: any, subIndex: number) => {
                        const isSubActive = location.pathname === sub.path;
                        return (
                          <div
                            key={subIndex}
                            className={`nav-item`}
                            onClick={(e) => { e.stopPropagation(); navigate(sub.path); }}
                            style={{ 
                              paddingLeft: '3.5rem', 
                              backgroundColor: isSubActive ? 'var(--hover-bg)' : 'transparent',
                              fontSize: '0.9rem',
                              height: '40px',
                              cursor: 'pointer'
                            }}
                          >
                            <div className="nav-icon" style={{ opacity: 0.7, color: isSubActive ? 'var(--accent-color)' : 'inherit' }}>{sub.icon}</div>
                            <span style={{ color: isSubActive ? 'var(--accent-color)' : 'inherit', opacity: isSubActive ? 1 : 0.8 }}>
                              {sub.label}
                            </span>
                          </div>
                        );
                      })}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <button className="logout-btn" onClick={handleLogout}>
            <LogOut size={20} />
            {isSidebarOpen && <span>Logout</span>}
          </button>
        </div>
      </motion.div>

      {/* Main Content */}
      <div className="main-content">
        <header className="top-bar">
          {/* Left Side: Title */}
          <div className="top-bar-left" style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0, flex: 1, overflow: 'hidden', WebkitAppRegion: 'no-drag' } as any}>
                <button className="mobile-menu-btn" onClick={() => setSidebarOpen(!isSidebarOpen)} aria-label={isSidebarOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-expanded={isSidebarOpen} style={{ flexShrink: 0 }}>
              <Menu size={22} />
            </button>
            <div className="page-title" style={{ minWidth: 0, flex: 1, overflow: 'hidden', WebkitAppRegion: 'drag' } as any}>
              <h1 style={{ fontSize: '1.15rem', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', margin: 0 }}>{title}</h1>
              <p className="breadcrumb" style={{ fontSize: '0.75rem', opacity: 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', margin: 0 }}>Leading Edge Software / {title}</p>
            </div>
          </div>

          {/* Right Side: Tools & Profile */}
          <div className="top-bar-right" style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexShrink: 0, WebkitAppRegion: 'no-drag' } as any}>
            
            {/* Live Clock */}
            <div className="topbar-clock" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 14px', background: 'rgba(0,0,0,0.04)', borderRadius: '10px' }}>
              <Clock size={16} style={{ color: 'var(--accent-color)' }} />
              <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, fontFamily: 'monospace', letterSpacing: '0.5px' }}>{formatTime(currentTime)}</span>
                <span style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>{formatDate(currentTime)}</span>
              </div>
            </div>

            {!isOnline && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', padding: '6px 16px', borderRadius: '20px', fontSize: '0.8rem', fontWeight: 700 }}>
                <div style={{ width: '8px', height: '8px', background: '#ef4444', borderRadius: '50%', boxShadow: '0 0 8px #ef4444' }} />
                OFFLINE
              </div>
            )}

            <div style={{ width: '1px', height: '24px', background: 'var(--border-color)', opacity: 0.5 }}></div>

            {/* Notification Bell */}
            <div ref={notifRef} style={{ position: 'relative' }}>
              <div
                onClick={() => setShowNotifDropdown(!showNotifDropdown)}
                style={{ cursor: 'pointer', padding: '8px', borderRadius: '10px', background: showNotifDropdown ? 'var(--hover-bg)' : 'transparent', transition: 'all 0.2s', position: 'relative' }}
              >
                <Bell size={20} style={{ color: unreadCount > 0 ? 'var(--accent-color)' : 'var(--text-secondary)' }} />
                {unreadCount > 0 && (
                  <span style={{ position: 'absolute', top: '2px', right: '2px', width: '16px', height: '16px', borderRadius: '50%', background: '#ef4444', color: 'white', fontSize: '0.65rem', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', border: '2px solid var(--card-bg)' }}>{unreadCount > 9 ? '9+' : unreadCount}</span>
                )}
              </div>

              {/* Notification Dropdown */}
              <AnimatePresence>
                {showNotifDropdown && (
                  <motion.div
                    initial={{ opacity: 0, y: -8, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -8, scale: 0.95 }}
                    transition={{ duration: 0.15 }}
                    style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, width: '340px', background: 'var(--card-bg)', border: '1px solid var(--border-color)', borderRadius: '12px', boxShadow: '0 12px 40px rgba(0,0,0,0.2)', zIndex: 1000, overflow: 'hidden' }}
                  >
                    <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <strong style={{ fontSize: '0.9rem' }}>Notifications</strong>
                      {unreadCount > 0 && <span style={{ background: 'rgba(99,102,241,0.15)', color: 'var(--accent-color)', padding: '1px 8px', borderRadius: '10px', fontSize: '0.75rem', fontWeight: 700 }}>{unreadCount} new</span>}
                    </div>
                    <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                      {notifications.slice(0, 5).map((n: any) => {
                        const dest = resolveDesktopNotificationTarget(n, { role: userRole, permissions: userPermissions });
                        return (
                        <div key={n.id} role={dest.actionable ? 'link' : 'button'} tabIndex={0} style={{ padding: '0.65rem 1rem', borderBottom: '1px solid var(--border-color)', background: n.is_read ? 'transparent' : 'rgba(99,102,241,0.04)', cursor: dest.actionable ? 'pointer' : 'default', transition: 'background 0.15s' }}
                          onClick={() => openNotification(n)}
                          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void openNotification(n); } }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            {!n.is_read && <div style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--accent-color)', flexShrink: 0 }} />}
                            <strong style={{ fontSize: '0.85rem', flex: 1 }}>{n.title}</strong>
                          </div>
                          {n.message && <p style={{ margin: '0.2rem 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.message}</p>}
                          {dest.actionable && dest.authorized && dest.label && <div style={{ marginTop: '0.25rem', color: 'var(--accent-color)', fontSize: '0.72rem', fontWeight: 700 }}>{dest.label} →</div>}
                          {dest.actionable && !dest.authorized && <div style={{ marginTop: '0.25rem', color: '#f59e0b', fontSize: '0.72rem', fontWeight: 600 }}>Restricted</div>}
                        </div>
                        );
                      })}
                      {notifications.length === 0 && <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>No notifications</div>}
                    </div>
                    <div style={{ padding: '0.5rem 1rem', borderTop: '1px solid var(--border-color)', textAlign: 'center' }}>
                      <span onClick={() => { navigate('/notifications'); setShowNotifDropdown(false); }} style={{ color: 'var(--accent-color)', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer' }}>View All Notifications</span>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <div className="user-profile" ref={profileRef} style={{ position: 'relative' }}>
              <span className="profile-username">{userName}</span>
              <button
                type="button"
                aria-label="Open account menu"
                aria-expanded={showProfileMenu}
                ref={profileTriggerRef}
                className="avatar"
                onClick={() => setShowProfileMenu(!showProfileMenu)}
                style={userAvatarUrl ? { padding: 0, overflow: 'hidden' } : undefined}
              >
                {userAvatarUrl ? (
                  <img
                    src={resolveImageSrc(userAvatarUrl)}
                    alt={userName}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
                    onError={() => setUserAvatarUrl('')}
                  />
                ) : (
                  userName.charAt(0)
                )}
              </button>

              {/* Profile Dropdown */}
              <AnimatePresence>
                {showProfileMenu && (
                  <motion.div
                    initial={{ opacity: 0, y: -8, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -8, scale: 0.95 }}
                    transition={{ duration: 0.15 }}
                    className="profile-dropdown"
                  >
                    <div className="profile-dropdown-header">
                      <div className="profile-dropdown-avatar" style={userAvatarUrl ? { padding: 0, overflow: 'hidden' } : undefined}>
                        {userAvatarUrl ? (
                          <img
                            src={resolveImageSrc(userAvatarUrl)}
                            alt={userName}
                            style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
                            onError={() => setUserAvatarUrl('')}
                          />
                        ) : (
                          userName.charAt(0)
                        )}
                      </div>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{userName}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{userRole || 'User'}</div>
                      </div>
                    </div>
                    <div className="profile-dropdown-divider" />
                    <button type="button" className="profile-dropdown-item" onClick={() => { navigate('/settings'); setShowProfileMenu(false); }}>
                      <Settings size={16} /> Account settings
                    </button>
                    <div className="profile-dropdown-divider" />
                    <button type="button" className="profile-dropdown-item profile-dropdown-logout" onClick={handleLogout}>
                      <LogOut size={16} /> Logout
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        {showAppActivity && appActivity.pendingCount > 0 && <div
          role="status"
          aria-live="polite"
          style={{ position: 'fixed', top: 76, right: 18, zIndex: 1100, display: 'inline-flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 999, border: '1px solid var(--border-color)', background: 'var(--card-bg)', color: 'var(--text-primary)', boxShadow: '0 6px 20px rgba(15,23,42,.14)', fontSize: 12, fontWeight: 600, pointerEvents: 'none' }}
        >
          <Loader2 size={15} className="upload-spinner" />{appActivity.label || 'Working in the background…'}{appActivity.pendingCount > 1 ? ` · ${appActivity.pendingCount} tasks` : ''}
        </div>}

        {licenseWarning && (
            <div style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', borderBottom: '1px solid rgba(239,68,68,0.3)', padding: '12px 24px', fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', zIndex: 10, fontSize: '0.9rem' }}>
                <Lock size={18} /> {licenseWarning}
            </div>
        )}

        <motion.main className="content-area" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16 }}>
          {children}
        </motion.main>
      </div>

      {/* Notification preview */}
      <AnimatePresence>
        {selectedNotification && (
          <div className="profile-modal-overlay" onClick={() => setSelectedNotification(null)}>
            <motion.section
              className="profile-modal notification-preview-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="notification-preview-title"
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              onClick={event => event.stopPropagation()}
            >
              <div className="notification-preview-header">
                <div className="notification-preview-icon"><Bell size={18} /></div>
                <div className="notification-preview-title-wrap">
                  <h2 id="notification-preview-title">{selectedNotification.title || 'Notification'}</h2>
                  <span>{selectedNotification.created_at ? new Date(selectedNotification.created_at).toLocaleString() : ''}</span>
                </div>
                <button aria-label="Close notification" onClick={() => setSelectedNotification(null)} className="notification-preview-close"><X size={18} /></button>
              </div>
              <p className="notification-preview-message">{selectedNotification.message || 'There are no additional details for this notification.'}</p>
              {selectedNotification.action_label && selectedNotification.action_path && (
                <button className="notification-preview-action" onClick={() => { const path = selectedNotification.action_path; setSelectedNotification(null); navigate(path); }}>
                  {selectedNotification.action_label}
                </button>
              )}
            </motion.section>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
};

export default DashboardLayout;
