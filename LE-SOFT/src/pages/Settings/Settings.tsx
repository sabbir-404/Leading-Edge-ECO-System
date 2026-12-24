// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
    Save, Download, RefreshCw, CheckCircle, AlertTriangle, User, Lock,
    Eye, EyeOff, DollarSign, Barcode, Printer, Database, Settings as SettingsIcon,
    Server, Sun, Moon, AtSign, Info, Clock, Key, Copy, CheckCheck, MonitorPlay,
    Compass, RotateCcw, Bell, Globe, Camera, Trash2, Shield
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTheme } from '../../context/ThemeContext';
import DashboardLayout from '../../components/DashboardLayout';
import { useToast } from '../../context/ToastContext';
import { PRINT_PAGE_SIZE_OPTIONS, getPrintPageSize, getPrintPageSizeKey } from '../../utils/printPageSize';
import { isSuperadmin } from '../../utils/permissions';
import { resolveImageSrc } from '../../utils/imageSrc';
import { requestTutorialReplay } from '../../components/tutorial/tutorialState';
import { DiagnosticsTab } from './DiagnosticsTab';
import { ActivityLogsTab } from './ActivityLogsTab';
import '../Accounting/Masters/Masters.css';

type SettingsTab = 'profile' | 'my_activity' | 'admin_audit' | 'system_hardware' | 'payment_methods' | 'database_api' | 'policy' | 'about' | 'license_generator' | 'versions' | 'diagnostics';

const canViewAdminAudit = (): boolean => {
    if (isSuperadmin()) return true;
    try {
        const perms = JSON.parse(localStorage.getItem('user_permissions') || '{}');
        return Boolean(perms?.view_audit_logs || perms?.manage_sessions);
    } catch {
        return false;
    }
};

const TAB_LIST: { id: SettingsTab; label: string; icon: React.ReactNode; adminOnly?: boolean; superadminOnly?: boolean; auditOnly?: boolean }[] = [
    { id: 'profile',            label: 'Profile',             icon: <User size={18} />       },
    { id: 'my_activity',        label: 'My Activity',         icon: <Clock size={18} />      },
    { id: 'admin_audit',        label: 'Activity Audit',      icon: <Shield size={18} />, auditOnly: true },
    { id: 'versions',           label: 'App Versions & Devices', icon: <MonitorPlay size={18} />, superadminOnly: true },
    { id: 'diagnostics',        label: 'System Diagnostics',  icon: <AlertTriangle size={18} />, superadminOnly: true },
    { id: 'system_hardware',    label: 'System & Hardware',    icon: <SettingsIcon size={18} />},
    { id: 'policy',             label: 'Policy',              icon: <Lock size={18} />, superadminOnly: true },
    { id: 'payment_methods',    label: 'Payment Methods',      icon: <DollarSign size={18} />, superadminOnly: true },
    { id: 'database_api',       label: 'Database Status',     icon: <Database size={18} />, superadminOnly: true },
    { id: 'license_generator',  label: 'License Generator',   icon: <Key size={18} />, superadminOnly: true },
    { id: 'about',              label: 'About',               icon: <Info size={18} />       },
];

const Settings: React.FC = () => {
    const location = useLocation();
    const { theme, toggleTheme } = useTheme();
    const { showToast } = useToast();
    const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
        const q = new URLSearchParams(window.location.search).get('tab');
        if (q === 'my_activity') return 'my_activity';
        if (q === 'admin_audit' && canViewAdminAudit()) return 'admin_audit';
        return 'profile';
    });

    // ── App version & updater ─────────────────────────────────────────────────
    const [updateStatus, setUpdateStatus] = useState<string>('idle');
    const [updateInfo, setUpdateInfo] = useState<any>(null);
    const [downloadProgress, setDownloadProgress] = useState(0);
    const [appVersion, setAppVersion] = useState('1.9.6');

    // ── Barcode ───────────────────────────────────────────────────────────────
    const STICKER_SIZES = ['38x25', '50x30', '58x40', '100x50'];
    const [stickerSize, setStickerSize] = useState(localStorage.getItem('barcode_sticker_size') || '50x30');
    const [printers, setPrinters] = useState<{name: string; isDefault: boolean}[]>([]);
    const [selectedPrinter, setSelectedPrinter] = useState(localStorage.getItem('barcode_printer') || '');
    const [barcodeSaved, setBarcodeSaved] = useState(false);
    const [printPageSizes, setPrintPageSizes] = useState(() =>
        PRINT_PAGE_SIZE_OPTIONS.reduce((acc, option) => {
            acc[option.key] = getPrintPageSize(option.key);
            return acc;
        }, {} as Record<string, 'A4' | 'A5'>)
    );

    // ── Profile ───────────────────────────────────────────────────────────────
    const signedInProfile = (() => {
        try { return JSON.parse(localStorage.getItem('user') || '{}'); } catch { return {}; }
    })();
    const [profileName, setProfileName] = useState(localStorage.getItem('user_name') || signedInProfile.full_name || '');
    const [profileUsername] = useState(signedInProfile.username || '');
    const [profileNameEditing, setProfileNameEditing] = useState(false);
    const [currentPassword, setCurrentPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showCurrentPw, setShowCurrentPw] = useState(false);
    const [showNewPw, setShowNewPw] = useState(false);
    const [showConfirmPw, setShowConfirmPw] = useState(false);
    const [profileSaving, setProfileSaving] = useState(false);

    // ── Shared Profile Picture ────────────────────────────────────────────────
    const avatarInputRef = useRef<HTMLInputElement>(null);
    const [avatarUrl, setAvatarUrl] = useState<string>(signedInProfile.avatar_url || localStorage.getItem('user_avatar_url') || '');
    const [pendingAvatarPreview, setPendingAvatarPreview] = useState<string>('');
    const [pendingAvatarBase64, setPendingAvatarBase64] = useState<string>('');
    const [pendingAvatarFilename, setPendingAvatarFilename] = useState<string>('');
    const [avatarBusy, setAvatarBusy] = useState(false);

    const syncLocalAvatarState = (nextUrl: string) => {
        setAvatarUrl(nextUrl);
        if (nextUrl) localStorage.setItem('user_avatar_url', nextUrl);
        else localStorage.removeItem('user_avatar_url');
        try {
            const u = JSON.parse(localStorage.getItem('user') || '{}');
            localStorage.setItem('user', JSON.stringify({ ...u, avatar_url: nextUrl || null }));
        } catch {}
        window.dispatchEvent(new Event('le-profile-avatar-updated'));
    };

    useEffect(() => {
        const q = new URLSearchParams(location.search).get('tab');
        if (q === 'my_activity') setActiveTab('my_activity');
        else if (q === 'admin_audit' && canViewAdminAudit()) setActiveTab('admin_audit');
    }, [location.search]);

    useEffect(() => {
        window.electron?.getMyProfile?.().then((res: any) => {
            if (res?.success && res?.profile) {
                const raw = res.profile.avatar_url || '';
                const ver = res.profile.avatar_updated_at ? String(new Date(res.profile.avatar_updated_at).getTime() || '') : '';
                const display = raw ? (ver ? `${raw}${raw.includes('?') ? '&' : '?'}v=${ver}` : raw) : '';
                syncLocalAvatarState(display);
            }
        }).catch(() => {});
    }, []);

    const handleAvatarFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            showToast('Unsupported image format. Please choose a JPEG, PNG, or WebP image.', 'error');
            e.target.value = '';
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            showToast('Profile picture must be 5 MB or smaller.', 'error');
            e.target.value = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = String(reader.result || '');
            setPendingAvatarPreview(dataUrl);
            setPendingAvatarBase64(dataUrl);
            setPendingAvatarFilename(file.name);
        };
        reader.readAsDataURL(file);
    };

    const handleAvatarUpload = async () => {
        if (!pendingAvatarBase64) return;
        setAvatarBusy(true);
        try {
            const res = await window.electron?.uploadMyAvatar?.({ base64: pendingAvatarBase64, filename: pendingAvatarFilename });
            if (!res?.success) throw new Error(res?.error || 'Failed to upload profile picture.');
            const raw = res.avatar_url || '';
            const ver = res.avatar_updated_at ? String(new Date(res.avatar_updated_at).getTime() || Date.now()) : String(Date.now());
            syncLocalAvatarState(raw ? `${raw}${raw.includes('?') ? '&' : '?'}v=${ver}` : '');
            setPendingAvatarPreview('');
            setPendingAvatarBase64('');
            setPendingAvatarFilename('');
            if (avatarInputRef.current) avatarInputRef.current.value = '';
            showToast('Profile picture updated across LE-SOFT Desktop and Staff Portal.', 'success');
        } catch (err: any) {
            showToast(err?.message || 'Could not upload profile picture.', 'error');
        } finally {
            setAvatarBusy(false);
        }
    };

    const handleAvatarRemove = async () => {
        if (!window.confirm('Remove your profile picture and restore your default initial avatar?')) return;
        setAvatarBusy(true);
        try {
            const res = await window.electron?.removeMyAvatar?.();
            if (!res?.success) throw new Error(res?.error || 'Failed to remove profile picture.');
            syncLocalAvatarState('');
            setPendingAvatarPreview('');
            setPendingAvatarBase64('');
            showToast('Profile picture removed.', 'success');
        } catch (err: any) {
            showToast(err?.message || 'Could not remove profile picture.', 'error');
        } finally {
            setAvatarBusy(false);
        }
    };

    // ── System settings ───────────────────────────────────────────────────────
    const [settings, setSettings] = useState({
        name: '', mailingName: '', address: '', country: 'Bangladesh',
        state: '', phone: '', email: '', financialYearFrom: '', booksBeginFrom: '', currencySymbol: '৳',
        maxExchangesPerBill: 1,
    });
    const [settingsLoading, setSettingsLoading] = useState(true);
    const [settingsSaved, setSettingsSaved] = useState(false);

    // ── Auto Logout ──────────────────────────────────────────────────────────
    const [autoLogoutEnabled, setAutoLogoutEnabled] = useState(localStorage.getItem('auto_logout_enabled') !== 'false');
    const [autoLogoutMinutes, setAutoLogoutMinutes] = useState(localStorage.getItem('auto_logout_minutes') || '15');

    // ── Windows Notification Center Settings ────────────────────────────────
    const [notifSettings, setNotifSettings] = useState({
        enabled: true,
        orderNotifications: true,
        updateNotifications: true,
        systemNotifications: true,
        connectionNotifications: true
    });
    const [notifSaved, setNotifSaved] = useState(false);

    // ── License Key Reveal ──────────────────────────────────────────────────
    const [licenseKeyReveal, setLicenseKeyReveal] = useState(localStorage.getItem('app_license_key') || 'Not Activated');
    const [licenseClickCount, setLicenseClickCount] = useState(0);
    const [showFullLicense, setShowFullLicense] = useState(false);

    // ── License Generator (Superadmin) ───────────────────────────────────────
    const [genMachineId, setGenMachineId] = useState('');
    const [genResult, setGenResult] = useState('');
    const [genError, setGenError] = useState('');
    const [genLoading, setGenLoading] = useState(false);
    const [genCopied, setGenCopied] = useState(false);

    useEffect(() => {
        if (licenseClickCount === 0) return;
        
        const timer = setTimeout(() => {
            setLicenseClickCount(0);
            setShowFullLicense(false);
        }, 5000);

        if (licenseClickCount >= 3) {
            setShowFullLicense(true);
        }

        return () => clearTimeout(timer);
    }, [licenseClickCount]);

    const maskLicense = (key: string) => {
        if (key === 'Not Activated') return key;
        if (key.length <= 8) return '****-****';
        return `${key.substring(0, 4)}-****-****-${key.substring(key.length - 4)}`;
    };

    // ── Database status (Superadmin only) ────────────────────────────────────
    const [dbHealthSnapshot, setDbHealthSnapshot] = useState<any>(null);
    const [dbHealthLoading, setDbHealthLoading] = useState(false);
    const [dbHealthError, setDbHealthError] = useState('');

    // ── Device Versions (Superadmin) ──────────────────────────────────────────
    const [deviceSessions, setDeviceSessions] = useState<any[]>([]);
    const [loadingDevices, setLoadingDevices] = useState(false);

    // ── Clear DB Modal (Superadmin) ───────────────────────────────────────────
    const [clearDbModal, setClearDbModal] = useState<{ section: string } | null>(null);
    const [clearDbPassword, setClearDbPassword] = useState('');
    const [clearDbConfirmText, setClearDbConfirmText] = useState('');
    const [clearDbLoading, setClearDbLoading] = useState(false);
    const [clearDbError, setClearDbError] = useState('');

    const fetchDeviceSessions = async () => {
        setLoadingDevices(true);
        try {
            const res = await window.electron.getDeviceSessions?.({ 
                isSuperadmin: localStorage.getItem('user_role') === 'superadmin' 
            });
            if (res?.success) setDeviceSessions(res.data);
        } catch (e) {
            console.error(e);
            showToast('Failed to load device sessions', 'error');
        }
        setLoadingDevices(false);
    };

    const handleForceUpdateAll = async () => {
        if (!confirm('Are you sure you want to force all active users to restart and update the software? This can cause immediate downtime.')) return;
        try {
            const res = await window.electron.forceUpdateAll?.({ 
                isSuperadmin: localStorage.getItem('user_role') === 'superadmin' 
            });
            if (res?.success) showToast('Force update broadcast sent successfully!', 'success');
            else showToast(res?.error || 'Failed to send broadcast', 'error');
        } catch (e: any) {
            showToast(e.message || 'Error occurred', 'error');
        }
    };

    // ── Clear Database (Superadmin) ───────────────────────────────────────────
    const openClearDbModal = (section: string) => {
        if (localStorage.getItem('user_role') !== 'superadmin') {
            showToast('Only superadmin can perform this action', 'error');
            return;
        }
        setClearDbPassword('');
        setClearDbConfirmText('');
        setClearDbError('');
        setClearDbModal({ section });
    };

    const handleClearDatabaseConfirm = async () => {
        if (!clearDbModal) return;
        const { section } = clearDbModal;
        const expected = `CLEAR ${section.toUpperCase()}`;

        if (clearDbConfirmText.trim() !== expected) {
            setClearDbError(`You must type "${expected}" exactly to confirm.`);
            return;
        }
        if (!clearDbPassword.trim()) {
            setClearDbError('Password is required.');
            return;
        }

        setClearDbLoading(true);
        setClearDbError('');
        try {
            const userObj = JSON.parse(localStorage.getItem('user') || '{}');
            const res = await window.electron.clearDatabase?.({
                section,
                password: clearDbPassword,
                username: userObj.username || userObj.email || localStorage.getItem('user_name'),
            });
            if (res?.success) {
                showToast(`Successfully cleared ${section} database!`, 'success');
                setClearDbModal(null);
            } else {
                setClearDbError(res?.error || 'Failed to clear database. Check your password.');
            }
        } catch (e: any) {
            setClearDbError(e.message || 'Unexpected error occurred.');
        }
        setClearDbLoading(false);
    };

    // ── Payment Methods ───────────────────────────────────────────────────────
    const [paymentMethods, setPaymentMethods] = useState<any[]>([]);
    const [loadingMethods, setLoadingMethods] = useState(false);

    const fetchPaymentMethods = async () => {
        setLoadingMethods(true);
        try {
            const data = await window.electron.getPaymentMethods();
            setPaymentMethods(data || []);
        } catch (e) {
            showToast('Failed to load payment methods', 'error');
        }
        setLoadingMethods(false);
    };

    useEffect(() => {
        if (activeTab === 'payment_methods') {
            fetchPaymentMethods();
        } else if (activeTab === 'versions') {
            fetchDeviceSessions();
        } else if (activeTab === 'system_hardware') {
            window.electron?.getNotificationSettings?.().then((res: any) => {
                if (res) setNotifSettings(res);
            }).catch(console.error);
        }
    }, [activeTab]);

    useEffect(() => {
        window.electron.getAppVersion?.().then((v: string) => setAppVersion(v || '1.0.0')).catch(() => {});
        window.electron.getPrinters?.().then((list: any[]) => {
            setPrinters(list || []);
            if (!localStorage.getItem('barcode_printer') && list.length > 0) {
                const def = list.find(p => p.isDefault) || list[0];
                setSelectedPrinter(def.name);
            }
        }).catch(() => {});
        const cleanup = window.electron.onUpdateStatus?.((data: any) => {
            if (data.status === 'available') { 
                setUpdateStatus('available'); 
                setUpdateInfo({ ...(data.info || {}), isManual: !!data.isManual }); 
            }
            else if (data.status === 'up-to-date') setUpdateStatus('up-to-date');
            else if (data.status === 'downloading') { setUpdateStatus('downloading'); setDownloadProgress(data.progress?.percent || 0); }
            else if (data.status === 'ready') setUpdateStatus('ready');
            else if (data.status === 'error') setUpdateStatus('error');
        });
        // Fetch system settings
        window.electron.getSettings?.().then((result: any) => {
            if (result) setSettings({
                name: result.name || '', mailingName: result.mailing_name || '',
                address: result.address || '', country: result.country || 'Bangladesh',
                state: result.state || '', phone: result.phone || '', email: result.email || '',
                financialYearFrom: result.financial_year_from || '', booksBeginFrom: result.books_begin_from || '',
                currencySymbol: result.base_currency_symbol || '৳',
                maxExchangesPerBill: result.max_exchanges_per_bill || 1,
            });
        }).catch(() => {}).finally(() => setSettingsLoading(false));
        checkSettingsLoad();
        return () => cleanup?.();
    }, []);

    const checkSettingsLoad = () => {
        // Non-technical settings initialized above; health checks are invoked only for superadmins in Database Status tab.
    };

    const refreshDatabaseStatus = async (forceRefresh = true) => {
        if (!isSuperadmin()) return;
        setDbHealthLoading(true);
        setDbHealthError('');
        try {
            const snap = await window.electron.getSuperadminDatabaseStatus?.({ forceRefresh });
            if (snap) {
                setDbHealthSnapshot(snap);
            } else {
                setDbHealthError('Unable to retrieve live status snapshot.');
            }
        } catch (e: any) {
            setDbHealthError(e?.message || 'Unable to retrieve live status.');
        } finally {
            setDbHealthLoading(false);
        }
    };

    const handleProfileSave = async () => {
        const nextName = profileName.trim();
        if (!nextName || nextName.length > 120) {
            showToast('Display name must contain 1 to 120 characters.', 'error');
            return;
        }
        setProfileSaving(true);
        try {
            const userId = parseInt(localStorage.getItem('user_id') || '0');
            if (!userId || !window.electron.updateUser) throw new Error('The profile update service is unavailable.');
            const result = await window.electron.updateUser({ id: userId, fullName: nextName });
            if (!result?.success) throw new Error(result?.error || 'The profile could not be saved.');
            localStorage.setItem('user_name', nextName);
            try {
                const user = JSON.parse(localStorage.getItem('user') || '{}');
                localStorage.setItem('user', JSON.stringify({ ...user, full_name: nextName }));
            } catch { /* The display name key remains the fallback source. */ }
            setProfileName(nextName);
            setProfileNameEditing(false);
            showToast('Display name updated!', 'success');
        } catch (error: any) {
            showToast(error?.message || 'Failed to update display name.', 'error');
        } finally {
            setProfileSaving(false);
        }
    };

    // ── AI Integration ────────────────────────────────────────────────────────
    const [geminiKey, setGeminiKey] = useState('');
    const [aiKeySaving, setAiKeySaving] = useState(false);

    useEffect(() => {
        const superadminAllowed = isSuperadmin();
        const auditAllowed = canViewAdminAudit();
        const activeMeta = TAB_LIST.find(t => t.id === activeTab);
        if ((activeMeta?.superadminOnly || activeMeta?.adminOnly) && !superadminAllowed) {
            setActiveTab('profile');
            return;
        }
        if (activeMeta?.auditOnly && !auditAllowed) {
            setActiveTab('profile');
            return;
        }
        if (activeTab === 'database_api' && superadminAllowed) {
            void refreshDatabaseStatus(true);
            const timer = setInterval(() => {
                void refreshDatabaseStatus(true);
            }, 15000);
            return () => clearInterval(timer);
        }
    }, [activeTab]);

    const handleSaveAiKey = async () => {
        setAiKeySaving(true);
        try {
            const res = await window.electron.saveAiKey?.(geminiKey);
            if (res?.success) showToast('AI API Key saved successfully!', 'success');
            else showToast(res?.error || 'Failed to save AI key', 'error');
        } catch { showToast('Failed to save AI key', 'error'); }
        setAiKeySaving(false);
    };

    const handlePasswordChange = async () => {
        if (!currentPassword || !newPassword || !confirmPassword) return showToast('Fill in all password fields', 'error');
        if (newPassword !== confirmPassword) return showToast('New passwords do not match', 'error');
        if (newPassword.length < 8 || newPassword.length > 128) return showToast('New password must be between 8 and 128 characters', 'error');
        if (newPassword === currentPassword) return showToast('New password must be different from your current password', 'error');
        try {
            const userId = parseInt(localStorage.getItem('user_id') || '0');
            const result = await window.electron.changePassword?.({ id: userId, currentPassword, newPassword });
            if (result?.success) {
                showToast('Password changed across LE-SOFT Desktop and Staff Portal! Other active sessions were signed out.', 'success');
                setCurrentPassword(''); setNewPassword(''); setConfirmPassword('');
            } else { showToast(result?.error || 'Incorrect current password', 'error'); }
        } catch { showToast('Failed to change password', 'error'); }
    };

    const handleSystemSave = async () => {
        try {
            await window.electron.updateSettings?.(settings);
            setSettingsSaved(true); setTimeout(() => setSettingsSaved(false), 3000);
            showToast('Settings saved!', 'success');
        } catch { showToast('Failed to save settings', 'error'); }
    };

    const handleBarcodeSave = () => {
        localStorage.setItem('barcode_sticker_size', stickerSize);
        localStorage.setItem('barcode_printer', selectedPrinter);
        Object.entries(printPageSizes).forEach(([key, value]) => {
            localStorage.setItem(getPrintPageSizeKey(key), value);
        });
        localStorage.setItem('auto_logout_enabled', autoLogoutEnabled.toString());
        localStorage.setItem('auto_logout_minutes', autoLogoutMinutes);
        setBarcodeSaved(true); setTimeout(() => setBarcodeSaved(false), 2500);
        showToast('Settings saved!', 'success');
    };

    const handleSaveNotificationSettings = async () => {
        if (!window.electron?.updateNotificationSettings) return;
        const res = await window.electron.updateNotificationSettings(notifSettings);
        if (res?.success) {
            setNotifSaved(true);
            setTimeout(() => setNotifSaved(false), 2500);
            showToast('Windows notification settings saved!', 'success');
        } else {
            showToast('Failed to save notification settings: ' + (res?.error || 'Unknown error'), 'error');
        }
    };

    // ── Inline styles ─────────────────────────────────────────────────────────
    const card: React.CSSProperties = {
        background: 'var(--card-bg)', borderRadius: '14px',
        border: '1px solid var(--border-color)', padding: '1.75rem', marginBottom: '1.5rem',
    };
    const cardHeader: React.CSSProperties = {
        display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.5rem',
    };
    const iconBox = (color: string, bg: string): React.CSSProperties => ({
        width: '38px', height: '38px', borderRadius: '10px', background: bg, color,
        display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    });
    const label: React.CSSProperties = {
        display: 'block', fontSize: '0.82rem', fontWeight: 600,
        color: 'var(--text-secondary)', marginBottom: '6px', textTransform: 'uppercase', letterSpacing: '0.04em',
    };
    const input: React.CSSProperties = {
        width: '100%', padding: '0.75rem 1rem', borderRadius: '8px',
        border: '1px solid var(--border-color)', background: 'var(--input-bg)',
        color: 'var(--text-primary)', fontSize: '0.92rem', boxSizing: 'border-box', outline: 'none',
    };
    const btn = (bg: string): React.CSSProperties => ({
        padding: '0.65rem 1.4rem', borderRadius: '8px', border: 'none',
        background: bg, color: '#fff', fontWeight: 600, cursor: 'pointer',
        display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.9rem',
    });

    return (
        <>
        <DashboardLayout title="Settings">
            <div style={{ maxWidth: '900px', margin: '0 auto' }}>

                {/* Tab strip */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '1.5rem', padding: '4px', background: 'var(--input-bg)', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                    {TAB_LIST.filter(t => {
                        if (t.auditOnly) return canViewAdminAudit();
                        if (t.superadminOnly || t.adminOnly) return isSuperadmin();
                        return true;
                    }).map(tab => (
                        <button
                            key={tab.id}
                            onClick={() => {
                                if (tab.auditOnly && !canViewAdminAudit()) return;
                                if ((tab.superadminOnly || tab.adminOnly) && !isSuperadmin()) return;
                                setActiveTab(tab.id);
                            }}
                            style={{
                                display: 'flex', alignItems: 'center', gap: '0.45rem',
                                padding: '0.52rem 0.95rem', borderRadius: '9px', border: 'none',
                                fontWeight: 600, fontSize: '0.84rem', cursor: 'pointer',
                                whiteSpace: 'nowrap', flexShrink: 0, transition: 'all 0.18s',
                                background: activeTab === tab.id ? 'var(--accent-color)' : 'transparent',
                                color: activeTab === tab.id ? '#fff' : 'var(--text-secondary)',
                            }}
                        >
                            {tab.icon} {tab.label}
                        </button>
                    ))}
                </div>

                <AnimatePresence mode="wait">
                    <motion.div key={activeTab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>

                        {/* ── MY ACTIVITY TAB (All authenticated users) ─── */}
                        {activeTab === 'my_activity' && (
                            <ActivityLogsTab mode="me" />
                        )}

                        {/* ── ADMIN ACTIVITY AUDIT TAB (Permission-gated) ─ */}
                        {activeTab === 'admin_audit' && canViewAdminAudit() && (
                            <ActivityLogsTab mode="admin" />
                        )}

                        {/* ── DIAGNOSTICS TAB (Superadmin only) ────────── */}
                        {activeTab === 'diagnostics' && isSuperadmin() && (
                            <DiagnosticsTab />
                        )}

                        {/* ── VERSIONS TAB (Superadmin only) ───────────── */}
                        {activeTab === 'versions' && isSuperadmin() && (
                            <>
                                <div style={card}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                            <div style={iconBox('#10b981', 'rgba(16,185,129,0.15)')}>
                                                <MonitorPlay size={20} />
                                            </div>
                                            <div>
                                                <h3 style={{ margin: 0, fontSize: '1.1rem', color: 'var(--text-primary)' }}>App Versions & Devices</h3>
                                                <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>View exact software versions and force cluster updates.</p>
                                            </div>
                                        </div>
                                        <button onClick={handleForceUpdateAll} style={btn('#ef4444')}>
                                            <Download size={18} /> Force Update All Users
                                        </button>
                                    </div>

                                    {loadingDevices ? (
                                        <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>Loading devices...</div>
                                    ) : (
                                        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                                            <thead>
                                                <tr style={{ background: 'var(--bg-color)' }}>
                                                    <th style={{ padding: '0.8rem', borderBottom: '1px solid var(--border-color)', fontWeight: 600, fontSize: '0.85rem' }}>User</th>
                                                    <th style={{ padding: '0.8rem', borderBottom: '1px solid var(--border-color)', fontWeight: 600, fontSize: '0.85rem' }}>Machine ID / Component</th>
                                                    <th style={{ padding: '0.8rem', borderBottom: '1px solid var(--border-color)', fontWeight: 600, fontSize: '0.85rem' }}>Platform</th>
                                                    <th style={{ padding: '0.8rem', borderBottom: '1px solid var(--border-color)', fontWeight: 600, fontSize: '0.85rem' }}>App Version</th>
                                                    <th style={{ padding: '0.8rem', borderBottom: '1px solid var(--border-color)', fontWeight: 600, fontSize: '0.85rem' }}>Status</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {deviceSessions.map((dev: any) => {
                                                    const isOnline = (new Date().getTime() - new Date(dev.last_seen || 0).getTime()) < 300000; // 5 mins
                                                    return (
                                                        <tr key={dev.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                                                            <td style={{ padding: '0.8rem', fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                                                                <strong>{dev.username || 'System Device'}</strong>
                                                            </td>
                                                            <td style={{ padding: '0.8rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                                                <div style={{ fontWeight: 600 }}>{dev.device_name}</div>
                                                                <div style={{ fontSize: '0.75rem', opacity: 0.7 }}>{dev.device_id.substring(0,16)}...</div>
                                                            </td>
                                                            <td style={{ padding: '0.8rem', fontSize: '0.9rem', color: 'var(--text-primary)', textTransform: 'capitalize' }}>{dev.platform}</td>
                                                            <td style={{ padding: '0.8rem', fontSize: '0.9rem' }}>
                                                                <span style={{ background: 'rgba(59,130,246,0.1)', color: '#3b82f6', padding: '2px 8px', borderRadius: '12px', fontWeight: 600 }}>
                                                                    v{dev.app_version}
                                                                </span>
                                                            </td>
                                                            <td style={{ padding: '0.8rem' }}>
                                                                {isOnline ? (
                                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#10b981', fontSize: '0.85rem', fontWeight: 600 }}>
                                                                        <span style={{ width: '8px', height: '8px', background: '#10b981', borderRadius: '50%' }}></span> Online
                                                                    </span>
                                                                ) : (
                                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)', fontSize: '0.85rem', fontWeight: 600 }}>
                                                                        <span style={{ width: '8px', height: '8px', background: 'var(--text-secondary)', borderRadius: '50%' }}></span> Offline
                                                                    </span>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                                {deviceSessions.length === 0 && (
                                                    <tr>
                                                        <td colSpan={5} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No device sessions found.</td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    )}
                                </div>

                            </>
                        )}


                        {/* ── PAYMENT METHODS TAB ─────────────────────────────── */}
                        {activeTab === 'payment_methods' && (
                            <>
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#10b981', 'rgba(16,185,129,0.12)')}><DollarSign size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Payment Options</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Manage available payment methods during billing</p>
                                        </div>
                                    </div>

                                    <div style={{ marginBottom: '1.5rem', padding: '1rem', background: 'var(--input-bg)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 150px', gap: '1rem', alignItems: 'flex-end' }}>
                                            <div>
                                                <span style={label}>Method Name</span>
                                                <input style={input} placeholder="e.g. bKash Personal" 
                                                    id="new-method-name" />
                                            </div>
                                            <div>
                                                <span style={label}>Provider / Type</span>
                                                <select style={input} id="new-method-provider">
                                                    <option value="Cash">Cash</option>
                                                    <option value="bKash">bKash (Mobile Banking)</option>
                                                    <option value="Nagad">Nagad (Mobile Banking)</option>
                                                    <option value="Card">Card</option>
                                                    <option value="Bank">Bank Transfer</option>
                                                </select>
                                            </div>
                                            <button onClick={async () => {
                                                const name = document.getElementById('new-method-name').value;
                                                const provider = document.getElementById('new-method-provider').value;
                                                if(!name) return showToast('Enter a name', 'error');
                                                const res = await window.electron.createPaymentMethod({
                                                    name, provider, type: provider === 'Cash' ? 'manual' : 'automated', is_active: true
                                                });
                                                if(res.success) {
                                                    document.getElementById('new-method-name').value = '';
                                                    showToast('Method added!', 'success');
                                                    fetchPaymentMethods();
                                                }
                                            }} style={btn('var(--accent-color)')}>Add Method</button>
                                        </div>
                                    </div>

                                    <div style={{ overflow: 'hidden', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
                                            <thead style={{ background: 'var(--input-bg)' }}>
                                                <tr>
                                                    <th style={{ padding: '0.75rem 1rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Name</th>
                                                    <th style={{ padding: '0.75rem 1rem', textAlign: 'left', borderBottom: '1px solid var(--border-color)' }}>Type</th>
                                                    <th style={{ padding: '0.75rem 1rem', textAlign: 'right', borderBottom: '1px solid var(--border-color)' }}>Actions</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {paymentMethods.length === 0 ? (
                                                    <tr><td colSpan={3} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>No payment methods added yet.</td></tr>
                                                ) : (
                                                    paymentMethods.map(m => (
                                                        <tr key={m.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                                                            <td style={{ padding: '0.75rem 1rem' }}>
                                                                <div style={{ fontWeight: 600 }}>{m.name}</div>
                                                                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{m.provider}</div>
                                                            </td>
                                                            <td style={{ padding: '0.75rem 1rem' }}>
                                                                <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '4px', background: m.type === 'automated' ? 'rgba(59,130,246,0.1)' : 'rgba(100,116,139,0.1)', color: m.type === 'automated' ? '#3b82f6' : '#64748b' }}>
                                                                    {m.type.toUpperCase()}
                                                                </span>
                                                            </td>
                                                            <td style={{ padding: '0.75rem 1rem', textAlign: 'right' }}>
                                                                <button onClick={async () => {
                                                                    if(confirm('Delete this method?')) {
                                                                        await window.electron.deletePaymentMethod(m.id);
                                                                        fetchPaymentMethods();
                                                                    }
                                                                }} style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer' }}><RefreshCw size={14} /></button>
                                                            </td>
                                                        </tr>
                                                    ))
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </>
                        )}

                        {/* ── PROFILE TAB ─────────────────────────────────────── */}
                        {activeTab === 'profile' && (
                            <>
                                {/* Shared Profile Picture Card */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#ec4899', 'rgba(236,72,153,0.12)')}><Camera size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Shared Profile Picture</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Synchronized across both LE-SOFT Desktop and the Staff Portal (JPEG, PNG, or WebP · max 5 MB)</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem', flexWrap: 'wrap' }}>
                                        <div style={{
                                            width: '78px', height: '78px', borderRadius: '50%', overflow: 'hidden',
                                            background: 'var(--accent-color)', color: '#fff',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            fontSize: '1.75rem', fontWeight: 700, flexShrink: 0,
                                            border: '2px solid var(--border-color)'
                                        }}>
                                            {(pendingAvatarPreview || avatarUrl) ? (
                                                <img
                                                    src={pendingAvatarPreview || resolveImageSrc(avatarUrl)}
                                                    alt="Profile avatar"
                                                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                                />
                                            ) : (
                                                (profileName || profileUsername || 'U').charAt(0).toUpperCase()
                                            )}
                                        </div>
                                        <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                                            <input
                                                ref={avatarInputRef}
                                                type="file"
                                                accept="image/jpeg,image/png,image/webp"
                                                onChange={handleAvatarFileSelected}
                                                style={{ display: 'none' }}
                                            />
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
                                                <button
                                                    type="button"
                                                    disabled={avatarBusy}
                                                    onClick={() => avatarInputRef.current?.click()}
                                                    style={btn('var(--accent-color)')}
                                                >
                                                    <Camera size={15} /> {avatarUrl ? 'Change Photo' : 'Upload Photo'}
                                                </button>
                                                {pendingAvatarBase64 && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            disabled={avatarBusy}
                                                            onClick={handleAvatarUpload}
                                                            style={btn('#10b981')}
                                                        >
                                                            <Save size={15} /> {avatarBusy ? 'Uploading…' : 'Save Photo'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            disabled={avatarBusy}
                                                            onClick={() => {
                                                                setPendingAvatarPreview('');
                                                                setPendingAvatarBase64('');
                                                                setPendingAvatarFilename('');
                                                                if (avatarInputRef.current) avatarInputRef.current.value = '';
                                                            }}
                                                            style={btn('var(--text-secondary)')}
                                                        >
                                                            Cancel
                                                        </button>
                                                    </>
                                                )}
                                                {avatarUrl && !pendingAvatarBase64 && (
                                                    <button
                                                        type="button"
                                                        disabled={avatarBusy}
                                                        onClick={handleAvatarRemove}
                                                        style={{ ...btn('#ef4444'), background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.3)' }}
                                                    >
                                                        <Trash2 size={15} /> Remove Photo
                                                    </button>
                                                )}
                                            </div>
                                            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                                {pendingAvatarFilename
                                                    ? `Previewing "${pendingAvatarFilename}". Click Save Photo to apply.`
                                                    : 'Select a photo to preview before saving.'}
                                            </span>
                                        </div>
                                    </div>
                                </div>

                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#f97316', 'rgba(249,115,22,0.12)')}><User size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Your profile</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Manage your own account details</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '1rem', marginBottom: '1rem' }}>
                                        <div><span style={label}>Username</span><div style={{ ...input, display: 'flex', alignItems: 'center', minHeight: 40, boxSizing: 'border-box', opacity: 0.75 }}>{profileUsername || 'Not available'}</div></div>
                                        <div><span style={label}>Role</span><div style={{ ...input, display: 'flex', alignItems: 'center', minHeight: 40, boxSizing: 'border-box', textTransform: 'capitalize', opacity: 0.75 }}>{localStorage.getItem('user_role') || signedInProfile.role || 'Staff'}</div></div>
                                        {signedInProfile.email && <div><span style={label}>Email</span><div style={{ ...input, display: 'flex', alignItems: 'center', minHeight: 40, boxSizing: 'border-box', opacity: 0.75, overflowWrap: 'anywhere' }}>{signedInProfile.email}</div></div>}
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0.75rem', flexWrap: 'wrap' }}>
                                        <div style={{ flex: '1 1 260px' }}>
                                            <span style={label}>Display name</span>
                                            <input style={input} value={profileName} disabled={!profileNameEditing} onChange={e => setProfileName(e.target.value)} maxLength={120} placeholder="Your display name" />
                                        </div>
                                        {!profileNameEditing ? (
                                            <button type="button" onClick={() => setProfileNameEditing(true)} style={btn('var(--accent-color)')}>Edit profile</button>
                                        ) : (
                                            <>
                                                <button type="button" onClick={() => { setProfileName(localStorage.getItem('user_name') || signedInProfile.full_name || ''); setProfileNameEditing(false); }} disabled={profileSaving} style={btn('var(--text-secondary)')}>Cancel</button>
                                                <button type="button" onClick={handleProfileSave} disabled={profileSaving} style={{ ...btn('var(--accent-color)'), opacity: profileSaving ? 0.7 : 1 }}>
                                                    <Save size={15} /> {profileSaving ? 'Saving…' : 'Save changes'}
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#3b82f6', 'rgba(59,130,246,0.12)')}><Lock size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Change Password</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Secure your account with a new password</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                                        <div>
                                            <span style={label}>Current Password</span>
                                            <div style={{ position: 'relative' }}>
                                                <input style={input} type={showCurrentPw ? 'text' : 'password'} value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} placeholder="Current password" />
                                                <span onClick={() => setShowCurrentPw(!showCurrentPw)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                                                    {showCurrentPw ? <EyeOff size={16} /> : <Eye size={16} />}
                                                </span>
                                            </div>
                                        </div>
                                        <div>
                                            <span style={label}>New Password</span>
                                            <div style={{ position: 'relative' }}>
                                                <input style={input} type={showNewPw ? 'text' : 'password'} value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="New password" />
                                                <span onClick={() => setShowNewPw(!showNewPw)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                                                    {showNewPw ? <EyeOff size={16} /> : <Eye size={16} />}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <div style={{ marginTop: '1rem' }}>
                                        <span style={label}>Confirm New Password</span>
                                        <div style={{ position: 'relative' }}>
                                            <input style={{ ...input, borderColor: confirmPassword && confirmPassword !== newPassword ? '#ef4444' : undefined }} type={showConfirmPw ? 'text' : 'password'} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="Confirm new password" />
                                            <span onClick={() => setShowConfirmPw(!showConfirmPw)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                                                {showConfirmPw ? <EyeOff size={16} /> : <Eye size={16} />}
                                            </span>
                                        </div>
                                        {confirmPassword && confirmPassword !== newPassword && <p style={{ color: '#ef4444', fontSize: '0.82rem', margin: '4px 0 0' }}>Passwords don't match</p>}
                                        <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '6px 0 0' }}>
                                            Policy: 8–128 characters, different from current password. Changing your password updates both Desktop and Staff Portal and signs out other sessions.
                                        </p>
                                    </div>
                                    <button onClick={handlePasswordChange} style={{ ...btn('var(--accent-color)'), marginTop: '1.25rem' }}>
                                        <Lock size={15} /> Change Password
                                    </button>
                                </div>

                                {/* Theme toggle */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#8b5cf6', 'rgba(139,92,246,0.12)')}>{theme === 'dark' ? <Moon size={20} /> : <Sun size={20} />}</div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Appearance</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Currently: {theme === 'dark' ? 'Dark Mode' : 'Light Mode'}</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: '1rem' }}>
                                        {['light', 'dark'].map(t => (
                                            <button key={t} onClick={() => { if (theme !== t) toggleTheme(); }}
                                                style={{ flex: 1, padding: '1rem', borderRadius: '10px', border: '2px solid', cursor: 'pointer', fontWeight: 600, fontSize: '0.95rem', transition: 'all 0.15s',
                                                    borderColor: theme === t ? 'var(--accent-color)' : 'var(--border-color)',
                                                    background: theme === t ? 'rgba(249,115,22,0.08)' : 'var(--input-bg)',
                                                    color: theme === t ? 'var(--accent-color)' : 'var(--text-secondary)',
                                                }}>
                                                {t === 'light' ? '☀️ Light Mode' : '🌙 Dark Mode'}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* MAKE Interactive Tutorial Replay Card */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#f97316', 'rgba(249,115,22,0.12)')}><Compass size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>MAKE Module Interactive Tutorial</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Review the 8-step guided walkthrough covering Dashboard, Catalog, Search, Orders, Attachments, Production Stages, and Ledger</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                                        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>
                                            Need a refresher on how the MAKE manufacturing pipeline operates? Replaying will restart the guided interactive walkthrough from the MAKE Dashboard.
                                        </p>
                                        <div>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    requestTutorialReplay();
                                                    showToast('MAKE Tutorial replay scheduled! Reloading application...', 'info');
                                                    setTimeout(() => {
                                                        window.location.hash = '#/make/place-order';
                                                        window.location.reload();
                                                    }, 800);
                                                }}
                                                style={{
                                                    ...btn('#f97316'),
                                                    padding: '9px 18px',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '8px',
                                                    fontWeight: 700,
                                                    fontSize: '0.88rem'
                                                }}
                                            >
                                                <RotateCcw size={16} /> Replay MAKE Tutorial
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}

                        {/* ── SYSTEM & HARDWARE TAB ─────────────────────────────── */}
                        {activeTab === 'system_hardware' && (
                            <>
                                {/* Keyboard shortcuts - MOVED TO TOP */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#f59e0b', 'rgba(245,158,11,0.12)')}><Save size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Keyboard Shortcuts</h2>
                                        </div>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '0.75rem' }}>
                                        {[
                                            { key: 'ESC',   desc: 'Close Modal / Go Back' },
                                            { key: 'Alt+D', desc: 'Dashboard' },
                                            { key: 'Alt+S', desc: 'Settings' },
                                            { key: 'Alt+B', desc: 'New Bill (Billing)' },
                                            { key: 'Alt+H', desc: 'Bill History' },
                                            { key: 'F2',    desc: 'Barcode Scan (Billing)' },
                                        ].map(s => (
                                            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.65rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--input-bg)' }}>
                                                <kbd style={{ background: theme === 'dark' ? '#334155' : '#f1f5f9', color: theme === 'dark' ? '#e2e8f0' : '#475569', padding: '2px 7px', borderRadius: '4px', border: '1px solid var(--border-color)', fontSize: '0.75rem', fontWeight: 700, minWidth: '42px', textAlign: 'center', fontFamily: 'monospace' }}>{s.key}</kbd>
                                                <span style={{ fontSize: '0.83rem', color: 'var(--text-secondary)' }}>{s.desc}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* Barcode & Printer Settings */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#f97316', 'rgba(249,115,22,0.12)')}><Barcode size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Barcode & Printer Settings</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Configure sticker size and target printer</p>
                                        </div>
                                    </div>

                                    <span style={label}>Sticker Size</span>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '0.75rem', marginBottom: '1.5rem' }}>
                                        {STICKER_SIZES.map(size => (
                                            <button key={size} onClick={() => setStickerSize(size)}
                                                style={{ padding: '0.75rem', borderRadius: '10px', border: '2px solid', cursor: 'pointer', fontWeight: 600, fontSize: '0.9rem', transition: 'all 0.15s',
                                                    borderColor: stickerSize === size ? 'var(--accent-color)' : 'var(--border-color)',
                                                    background: stickerSize === size ? 'rgba(249,115,22,0.08)' : 'var(--input-bg)',
                                                    color: stickerSize === size ? 'var(--accent-color)' : 'var(--text-secondary)',
                                                }}>
                                                {size} mm
                                            </button>
                                        ))}
                                    </div>

                                    <span style={label}>Printer</span>
                                    {printers.length === 0 ? (
                                        <div style={{ padding: '1rem', borderRadius: '8px', background: 'var(--input-bg)', border: '1px solid var(--border-color)', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                                            No printers detected. Connect a printer and restart the app.
                                        </div>
                                    ) : (
                                        <select value={selectedPrinter} onChange={e => setSelectedPrinter(e.target.value)}
                                            style={{ ...input, padding: '0.75rem 1rem' }}>
                                            <option value="">Default Printer</option>
                                            {printers.map(p => (
                                                <option key={p.name} value={p.name}>{p.name}{p.isDefault ? ' (Default)' : ''}</option>
                                            ))}
                                        </select>
                                    )}

                                    <button onClick={handleBarcodeSave} style={{ ...btn(barcodeSaved ? '#22c55e' : 'var(--accent-color)'), marginTop: '1.5rem', transition: 'background 0.3s' }}>
                                        <Save size={15} /> {barcodeSaved ? '✓ Saved!' : 'Save Barcode Settings'}
                                    </button>
                                </div>

                                {/* Document Print Page Sizes */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#0ea5e9', 'rgba(14,165,233,0.12)')}><Printer size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Print Page Sizes</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Set A4 or A5 separately for each print document</p>
                                        </div>
                                    </div>

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.85rem' }}>
                                        {PRINT_PAGE_SIZE_OPTIONS.map(option => (
                                            <div key={option.key} style={{ padding: '0.85rem', borderRadius: '10px', border: '1px solid var(--border-color)', background: 'var(--input-bg)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
                                                <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>{option.label}</span>
                                                <select
                                                    value={printPageSizes[option.key] || 'A4'}
                                                    onChange={e => setPrintPageSizes(prev => ({ ...prev, [option.key]: e.target.value as 'A4' | 'A5' }))}
                                                    style={{ ...input, width: '96px', padding: '0.55rem 0.65rem' }}
                                                >
                                                    <option value="A4">A4</option>
                                                    <option value="A5">A5</option>
                                                </select>
                                            </div>
                                        ))}
                                    </div>

                                    <button onClick={handleBarcodeSave} style={{ ...btn(barcodeSaved ? '#22c55e' : 'var(--accent-color)'), marginTop: '1.5rem', transition: 'background 0.3s' }}>
                                        <Save size={15} /> {barcodeSaved ? '✓ Saved!' : 'Save Print Settings'}
                                    </button>
                                </div>

                                {/* Auto Logout Settings */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#ef4444', 'rgba(239,68,68,0.12)')}><Clock size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Auto Logout</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Automatically logout after period of inactivity</p>
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem', padding: '1rem', background: 'var(--input-bg)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                                        <div>
                                            <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>Enable Auto-Logout</div>
                                            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Logout user if inactive</div>
                                        </div>
                                        <div 
                                            onClick={() => setAutoLogoutEnabled(!autoLogoutEnabled)}
                                            style={{
                                                width: '48px', height: '24px', borderRadius: '12px', background: autoLogoutEnabled ? 'var(--accent-color)' : '#475569',
                                                position: 'relative', cursor: 'pointer', transition: 'all 0.3s',
                                            }}
                                        >
                                            <div style={{
                                                width: '18px', height: '18px', borderRadius: '50%', background: '#fff',
                                                position: 'absolute', top: '3px', left: autoLogoutEnabled ? '27px' : '3px',
                                                transition: 'all 0.3s',
                                            }} />
                                        </div>
                                    </div>

                                    {autoLogoutEnabled && (
                                        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}>
                                            <span style={label}>Idle Timeout (Minutes)</span>
                                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '0.75rem' }}>
                                                {['5', '10', '15', '30', '60'].map(min => (
                                                    <button key={min} onClick={() => setAutoLogoutMinutes(min)}
                                                        style={{ padding: '0.75rem', borderRadius: '10px', border: '2px solid', cursor: 'pointer', fontWeight: 600, fontSize: '0.9rem', transition: 'all 0.15s',
                                                            borderColor: autoLogoutMinutes === min ? 'var(--accent-color)' : 'var(--border-color)',
                                                            background: autoLogoutMinutes === min ? 'rgba(249,115,22,0.08)' : 'var(--input-bg)',
                                                            color: autoLogoutMinutes === min ? 'var(--accent-color)' : 'var(--text-secondary)',
                                                        }}>
                                                        {min}m
                                                    </button>
                                                ))}
                                            </div>
                                        </motion.div>
                                    )}

                                    <button onClick={handleBarcodeSave} style={{ ...btn(barcodeSaved ? '#22c55e' : 'var(--accent-color)'), marginTop: '1.5rem', transition: 'background 0.3s' }}>
                                        <Save size={15} /> {barcodeSaved ? '✓ Saved!' : 'Save Auto-Logout Settings'}
                                    </button>
                                </div>

                                {/* Windows Action Center Notifications */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#6366f1', 'rgba(99,102,241,0.12)')}><Bell size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Windows Action Center Notifications</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Native Windows desktop notifications (AppUserModelID com.leadingedge.lesoft)</p>
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', padding: '1rem', background: 'var(--input-bg)', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
                                        <div>
                                            <div style={{ fontWeight: 600, fontSize: '0.95rem' }}>Enable Desktop Notifications</div>
                                            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Master switch for Windows native notification toasts</div>
                                        </div>
                                        <div
                                            onClick={() => setNotifSettings({ ...notifSettings, enabled: !notifSettings.enabled })}
                                            style={{
                                                width: '48px', height: '24px', borderRadius: '12px', background: notifSettings.enabled ? 'var(--accent-color)' : '#475569',
                                                position: 'relative', cursor: 'pointer', transition: 'all 0.3s',
                                            }}
                                        >
                                            <div style={{
                                                width: '18px', height: '18px', borderRadius: '50%', background: '#fff',
                                                position: 'absolute', top: '3px', left: notifSettings.enabled ? '27px' : '3px',
                                                transition: 'all 0.3s',
                                            }} />
                                        </div>
                                    </div>

                                    {notifSettings.enabled && (
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '0.75rem', marginBottom: '1rem' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.85rem 1rem', background: 'var(--input-bg)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                                                <div>
                                                    <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Order Confirmations</div>
                                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>When new orders are successfully placed</div>
                                                </div>
                                                <input type="checkbox" checked={notifSettings.orderNotifications} onChange={e => setNotifSettings({ ...notifSettings, orderNotifications: e.target.checked })} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-color)', cursor: 'pointer' }} />
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.85rem 1rem', background: 'var(--input-bg)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                                                <div>
                                                    <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Update Alerts</div>
                                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>When software updates are available</div>
                                                </div>
                                                <input type="checkbox" checked={notifSettings.updateNotifications} onChange={e => setNotifSettings({ ...notifSettings, updateNotifications: e.target.checked })} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-color)', cursor: 'pointer' }} />
                                            </div>
                                            {isSuperadmin() && (
                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.85rem 1rem', background: 'var(--input-bg)', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                                                    <div>
                                                        <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>Service Health Alerts</div>
                                                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Administrative service availability and recovery alerts</div>
                                                    </div>
                                                    <input type="checkbox" checked={notifSettings.connectionNotifications} onChange={e => setNotifSettings({ ...notifSettings, connectionNotifications: e.target.checked })} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-color)', cursor: 'pointer' }} />
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    <button onClick={handleSaveNotificationSettings} style={{ ...btn(notifSaved ? '#22c55e' : 'var(--accent-color)'), transition: 'background 0.3s' }}>
                                        <Save size={15} /> {notifSaved ? '✓ Saved!' : 'Save Notification Settings'}
                                    </button>
                                </div>
                            </>
                        )}



                        {/* ── DATABASE STATUS TAB (Superadmin only) ─────────────── */}
                        {activeTab === 'database_api' && isSuperadmin() && (
                            <>
                                <div style={card}>
                                    <div style={{ ...cardHeader, justifyContent: 'space-between', flexWrap: 'wrap' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                            <div style={iconBox('#10b981', 'rgba(16,185,129,0.12)')}><Database size={20} /></div>
                                            <div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                                                    <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Database Status</h2>
                                                    {dbHealthSnapshot && (
                                                        <span style={{
                                                            padding: '2px 10px',
                                                            borderRadius: '999px',
                                                            fontSize: '0.74rem',
                                                            fontWeight: 700,
                                                            textTransform: 'uppercase',
                                                            background: dbHealthSnapshot.overallState === 'healthy'
                                                                ? 'rgba(16,185,129,0.15)'
                                                                : dbHealthSnapshot.overallState === 'degraded'
                                                                    ? 'rgba(245,158,11,0.15)'
                                                                    : 'rgba(239,68,68,0.15)',
                                                            color: dbHealthSnapshot.overallState === 'healthy'
                                                                ? '#10b981'
                                                                : dbHealthSnapshot.overallState === 'degraded'
                                                                    ? '#f59e0b'
                                                                    : '#ef4444',
                                                        }}>
                                                            {dbHealthSnapshot.overallState}
                                                        </span>
                                                    )}
                                                </div>
                                                <p style={{ margin: '2px 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                                    Live health checks for business database, file storage, and portal services (auto-refreshes every 15s while open)
                                                </p>
                                            </div>
                                        </div>
                                        <button
                                            onClick={() => void refreshDatabaseStatus(true)}
                                            disabled={dbHealthLoading}
                                            style={{ padding: '0.55rem 1rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--hover-bg)', color: 'var(--text-primary)', cursor: dbHealthLoading ? 'wait' : 'pointer', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem' }}
                                        >
                                            <RefreshCw size={14} className={dbHealthLoading ? 'animate-spin' : ''} /> {dbHealthLoading ? 'Checking…' : 'Refresh Status'}
                                        </button>
                                    </div>

                                    {dbHealthError && (
                                        <div style={{ padding: '0.85rem 1rem', borderRadius: '10px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', color: '#ef4444', fontSize: '0.84rem', marginBottom: '1rem' }}>
                                            {dbHealthError}
                                        </div>
                                    )}

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
                                        {(['database', 'storage', 'portal', 'website'] as const).map((key) => {
                                            const item = dbHealthSnapshot?.services?.[key];
                                            const status = item?.status || 'unavailable';
                                            const badgeColor = status === 'healthy' ? '#10b981' : status === 'degraded' ? '#f59e0b' : '#ef4444';
                                            const badgeBg = status === 'healthy' ? 'rgba(16,185,129,0.12)' : status === 'degraded' ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.12)';
                                            const fallbackName = key === 'database' ? 'Main Business Database' : key === 'storage' ? 'Storage Service' : key === 'portal' ? 'Staff Portal Website' : 'Company Website';
                                            return (
                                                <div key={key} style={{ padding: '1.1rem', borderRadius: '12px', background: 'var(--input-bg)', border: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                                            {key === 'portal' || key === 'website' ? <Globe size={16} color={badgeColor} /> : <Server size={16} color={badgeColor} />}
                                                            <strong style={{ fontSize: '0.92rem', color: 'var(--text-primary)' }}>{item?.name || fallbackName}</strong>
                                                        </div>
                                                        <span style={{ padding: '2px 8px', borderRadius: '999px', fontSize: '0.74rem', fontWeight: 700, background: badgeBg, color: badgeColor, textTransform: 'capitalize' }}>
                                                            {dbHealthLoading && !item ? 'Checking' : (item?.statusLabel || status)}
                                                        </span>
                                                    </div>

                                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                                        <div>
                                                            <div style={{ opacity: 0.7 }}>Response</div>
                                                            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                {item?.responseStatus != null ? `HTTP ${item.responseStatus}` : 'No response'}
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <div style={{ opacity: 0.7 }}>Latency</div>
                                                            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                {item ? `${item.latencyMs} ms` : '—'}
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <div style={{ opacity: 0.7 }}>Last Check</div>
                                                            <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                                                                {item?.lastCheckedAt ? new Date(item.lastCheckedAt).toLocaleTimeString() : '—'}
                                                            </div>
                                                        </div>
                                                        <div>
                                                            <div style={{ opacity: 0.7 }}>Last Healthy</div>
                                                            <div style={{ fontWeight: 500, color: 'var(--text-primary)' }}>
                                                                {item?.lastSuccessfulCheckAt ? new Date(item.lastSuccessfulCheckAt).toLocaleTimeString() : 'Not recorded'}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {status !== 'healthy' && item?.diagnostic && (
                                                        <div style={{ padding: '0.55rem 0.75rem', borderRadius: '8px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', fontSize: '0.76rem', color: '#ef4444', lineHeight: 1.45 }}>
                                                            <strong>Diagnostics:</strong> {item.diagnostic}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {dbHealthSnapshot?.summary && (
                                        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', padding: '0.85rem 1rem', borderRadius: '10px', background: 'var(--input-bg)', border: '1px solid var(--border-color)', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                            <span><strong style={{ color: 'var(--text-primary)' }}>Pending Sync Operations:</strong> {dbHealthSnapshot.summary.outboxPending}</span>
                                            <span><strong style={{ color: dbHealthSnapshot.summary.deadLetterCount > 0 ? '#ef4444' : 'var(--text-primary)' }}>Requires Attention:</strong> {dbHealthSnapshot.summary.deadLetterCount}</span>
                                            <span><strong style={{ color: 'var(--text-primary)' }}>Pending File Uploads:</strong> {dbHealthSnapshot.summary.pendingUploads}</span>
                                            <span style={{ marginLeft: 'auto' }}><Clock size={12} style={{ verticalAlign: 'middle', marginRight: '4px' }} />Checked {new Date(dbHealthSnapshot.checkedAt).toLocaleString()}</span>
                                        </div>
                                    )}
                                </div>

                                {/* Superadmin Only: Database Cleanup */}
                                {isSuperadmin() && (
                                    <div style={card}>
                                        <div style={cardHeader}>
                                            <div style={iconBox('#ef4444', 'rgba(239,68,68,0.12)')}><AlertTriangle size={20} /></div>
                                            <div>
                                                <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: '#ef4444' }}>Danger Zone: Clear Database</h2>
                                                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Irreversibly delete business data records. Requires superadmin password.</p>
                                            </div>
                                        </div>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
                                            <button onClick={() => openClearDbModal('products')} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.05)', color: '#ef4444', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }}>
                                                🗑️ Clear Product Database
                                            </button>
                                            <button onClick={() => openClearDbModal('billing')} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.05)', color: '#ef4444', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }}>
                                                🗑️ Clear Billing Database
                                            </button>
                                            <button onClick={() => openClearDbModal('customer')} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.05)', color: '#ef4444', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }}>
                                                🗑️ Clear Customer Database
                                            </button>
                                            <button onClick={() => openClearDbModal('requisitions')} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.05)', color: '#ef4444', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }}>
                                                🗑️ Clear Requisitions
                                            </button>
                                            <button onClick={() => openClearDbModal('masters')} style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid #ef4444', background: 'rgba(239,68,68,0.05)', color: '#ef4444', fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s' }}>
                                                🗑️ Clear Masters & Vouchers
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {/* AI Integration Section (write-only input; never displays saved key) */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#8b5cf6', 'rgba(139,92,246,0.12)')}><AtSign size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>AI Integrations</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Automated Market Price Analysis & Comparisons</p>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: '1rem', flexDirection: 'column' }}>
                                        <div>
                                            <span style={label}>Update AI API Key</span>
                                            <div style={{ display: 'flex', gap: '0.75rem' }}>
                                                <input 
                                                    style={input} 
                                                    type="password" 
                                                    value={geminiKey} 
                                                    onChange={e => setGeminiKey(e.target.value)} 
                                                    placeholder="Enter new AI API key to rotate..." 
                                                    autoComplete="new-password"
                                                />
                                                <button 
                                                    onClick={handleSaveAiKey} 
                                                    disabled={aiKeySaving}
                                                    style={{ ...btn('var(--accent-color)'), whiteSpace: 'nowrap', opacity: aiKeySaving ? 0.7 : 1 }}
                                                >
                                                    {aiKeySaving ? 'Saving...' : 'Save AI Key'}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </>
                        )}

                        {/* ── LICENSE GENERATOR TAB ──────────────────────────────── */}
                        {activeTab === 'license_generator' && isSuperadmin() && (
                            <>
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#f43f5e', 'rgba(244,63,94,0.12)')}><Key size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>License Key Generator</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Superadmin only — generate a machine-locked license key for a customer</p>
                                        </div>
                                    </div>

                                    {/* Info box */}
                                    <div style={{ padding: '0.85rem 1rem', borderRadius: '10px', background: 'rgba(244,63,94,0.06)', border: '1px solid rgba(244,63,94,0.2)', marginBottom: '1.5rem', fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                                        <strong style={{ color: '#f43f5e' }}>🔐 How it works:</strong><br />
                                        The customer opens LE SOFT on their machine. The License Gate screen shows their <strong>Machine ID</strong>.
                                        They send you that ID, you paste it here, and generate a key that works <em>only on that machine</em>.
                                    </div>

                                    <span style={label}>Customer Machine ID</span>
                                    <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                        Must start with <code style={{ fontFamily: 'monospace', background: 'var(--input-bg)', padding: '1px 5px', borderRadius: '4px' }}>LE-</code> (e.g. <code style={{ fontFamily: 'monospace', background: 'var(--input-bg)', padding: '1px 5px', borderRadius: '4px' }}>LE-A1B2-C3D4-E5F6</code>)
                                    </p>
                                    <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1.5rem' }}>
                                        <input
                                            id="gen-machine-id"
                                            style={{ ...input, fontFamily: 'monospace', letterSpacing: '0.05em' }}
                                            placeholder="LE-A1B2-C3D4-E5F6"
                                            value={genMachineId}
                                            onChange={e => { setGenMachineId(e.target.value); setGenResult(''); setGenError(''); }}
                                            onKeyDown={e => { if (e.key === 'Enter') document.getElementById('gen-btn')?.click(); }}
                                        />
                                        <button
                                            id="gen-btn"
                                            disabled={genLoading || !genMachineId.trim()}
                                            onClick={async () => {
                                                setGenLoading(true); setGenResult(''); setGenError('');
                                                try {
                                                    const res = await (window.electron as any).generateLicenseKey?.({ machineId: genMachineId.trim() });
                                                    if (res?.success) setGenResult(res.key);
                                                    else setGenError(res?.error || 'Generation failed');
                                                } catch (e: any) { setGenError(e.message || 'Unknown error'); }
                                                setGenLoading(false);
                                            }}
                                            style={{ ...btn('#f43f5e'), whiteSpace: 'nowrap', opacity: genLoading || !genMachineId.trim() ? 0.6 : 1 }}
                                        >
                                            <Key size={15} /> {genLoading ? 'Generating…' : 'Generate Key'}
                                        </button>
                                    </div>

                                    {genError && (
                                        <div style={{ padding: '0.85rem 1rem', borderRadius: '10px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)', color: '#ef4444', fontSize: '0.88rem', fontWeight: 600, marginBottom: '1rem' }}>
                                            ⚠ {genError}
                                        </div>
                                    )}

                                    {genResult && (
                                        <div style={{ padding: '1.25rem', borderRadius: '12px', background: 'rgba(16,185,129,0.08)', border: '2px solid rgba(16,185,129,0.3)' }}>
                                            <p style={{ margin: '0 0 0.5rem', fontSize: '0.78rem', fontWeight: 700, color: '#10b981', textTransform: 'uppercase', letterSpacing: '0.06em' }}>✓ License Key Generated</p>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                                <code style={{
                                                    flex: 1, fontFamily: 'monospace', fontSize: '1.05rem', fontWeight: 700,
                                                    letterSpacing: '0.08em', color: 'var(--text-primary)',
                                                    padding: '0.75rem 1rem', borderRadius: '8px',
                                                    background: 'var(--input-bg)', border: '1px solid var(--border-color)',
                                                    wordBreak: 'break-all', userSelect: 'all'
                                                }}>
                                                    {genResult}
                                                </code>
                                                <button
                                                    onClick={() => {
                                                        navigator.clipboard.writeText(genResult).then(() => {
                                                            setGenCopied(true);
                                                            setTimeout(() => setGenCopied(false), 2500);
                                                        });
                                                    }}
                                                    style={{ padding: '0.75rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: genCopied ? 'rgba(16,185,129,0.1)' : 'var(--input-bg)', color: genCopied ? '#10b981' : 'var(--text-secondary)', cursor: 'pointer', display: 'flex', alignItems: 'center', transition: 'all 0.2s', flexShrink: 0 }}
                                                    title="Copy to clipboard"
                                                >
                                                    {genCopied ? <CheckCheck size={18} /> : <Copy size={18} />}
                                                </button>
                                            </div>
                                            <p style={{ margin: '0.75rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                                                Send this key to the customer. It will <strong>only work</strong> on the machine with Machine ID <code style={{ fontFamily: 'monospace' }}>{genMachineId}</code>.
                                            </p>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}

                        {/* ── POLICY TAB (Superadmin only) ────────────────────── */}
                        {activeTab === 'policy' && isSuperadmin() && (
                            <>
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#ef4444', 'rgba(239,68,68,0.12)')}><Lock size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Business Policies</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Set guardrails for business operations</p>
                                        </div>
                                    </div>

                                    <div style={{ marginBottom: '1.5rem' }}>
                                        <span style={label}>Max Exchanges per Bill</span>
                                        <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                                            Limit how many times an exchange can be processed against a single original invoice.
                                        </p>
                                        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                                            <input 
                                                type="number" 
                                                style={{ ...input, width: '120px' }} 
                                                value={settings.maxExchangesPerBill} 
                                                onChange={e => setSettings(p => ({ ...p, maxExchangesPerBill: parseInt(e.target.value) || 1 }))}
                                                min={1} 
                                            />
                                            <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>times</span>
                                        </div>
                                    </div>

                                    <button onClick={handleSystemSave} style={btn('var(--accent-color)')}>
                                        <Save size={15} /> Save Policy Settings
                                    </button>
                                </div>
                            </>
                        )}

                        {/* ── ABOUT TAB ───────────────────────────────────────── */}
                        {activeTab === 'about' && (
                            <>
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#eab308', 'rgba(234,179,8,0.12)')}><Info size={20} /></div>
                                        <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, cursor: 'default' }}>About LE SOFT</h2>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                                        {[
                                            { k: 'App Name', v: 'LE SOFT' },
                                            { k: 'Version', v: `v${appVersion} (Build 2026)` },
                                            { k: 'Developer', v: 'Leading Edge' },
                                            { k: 'License', v: 'Proprietary' },
                                            { k: 'License Key', v: showFullLicense ? licenseKeyReveal : maskLicense(licenseKeyReveal), isInteractive: true },
                                        ].map(r => (
                                            <div 
                                                key={r.k} 
                                                onClick={() => r.isInteractive && setLicenseClickCount(prev => prev + 1)}
                                                style={{ 
                                                    padding: '0.85rem 1rem', 
                                                    borderRadius: '10px', 
                                                    background: 'var(--input-bg)', 
                                                    border: '1px solid var(--border-color)',
                                                    cursor: r.isInteractive ? 'pointer' : 'default',
                                                    userSelect: r.isInteractive ? 'none' : 'text',
                                                    transition: 'all 0.2s',
                                                    ...(r.isInteractive && licenseClickCount > 0 && licenseClickCount < 3 ? { borderColor: 'var(--accent-color)', background: 'rgba(249,115,22,0.05)' } : {})
                                                }}
                                            >
                                                <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>{r.k}</p>
                                                <p style={{ 
                                                    margin: '4px 0 0', 
                                                    fontSize: '1rem', 
                                                    fontWeight: 700,
                                                    fontFamily: r.isInteractive ? 'monospace' : 'inherit',
                                                    color: r.isInteractive && showFullLicense ? 'var(--accent-color)' : 'var(--text-primary)'
                                                }}>{r.v}</p>
                                            </div>
                                        ))}
                                    </div>
                                    <p style={{ marginTop: '1.5rem', fontSize: '0.85rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                                        LE SOFT — Accounting & Inventory Management System.<br />
                                        All rights reserved. Unauthorized use or distribution is strictly prohibited.
                                    </p>
                                </div>

                                {/* Software Update - MOVED TO ABOUT */}
                                <div style={card}>
                                    <div style={cardHeader}>
                                        <div style={iconBox('#3b82f6', 'rgba(59,130,246,0.12)')}><Download size={20} /></div>
                                        <div>
                                            <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700 }}>Software Update</h2>
                                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>Check for the latest features and fixes</p>
                                        </div>
                                    </div>
                                    <p style={{ margin: '0 0 1rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                                        {updateStatus === 'idle' && 'Click to check for updates'}
                                        {updateStatus === 'checking' && 'Checking for updates…'}
                                        {updateStatus === 'up-to-date' && '✓ You are on the latest version'}
                                        {updateStatus === 'available' && `Update available: v${String(updateInfo?.version || 'new').replace(/^v/i, '')}`}
                                        {updateStatus === 'downloading' && `Downloading… ${Math.round(downloadProgress)}%`}
                                        {updateStatus === 'ready' && 'Update downloaded — ready to install!'}
                                        {updateStatus === 'error' && 'Update check failed. Try again later.'}
                                    </p>
                                    {updateStatus === 'available' && updateInfo?.isManual && (
                                        <p style={{ margin: '0 0 1rem', fontSize: '0.82rem', color: '#dc2626', fontWeight: 600, background: '#fef2f2', padding: '0.75rem', borderRadius: '8px', border: '1px solid #fca5a5' }}>
                                            {updateInfo.releaseNotes || 'Automatic installation is unavailable on this system. Please download the latest version manually.'}
                                        </p>
                                    )}
                                    {updateStatus === 'downloading' && (
                                        <div style={{ width: '100%', height: '6px', borderRadius: '3px', background: 'var(--border-color)', marginBottom: '1rem', overflow: 'hidden' }}>
                                            <div style={{ width: `${downloadProgress}%`, height: '100%', borderRadius: '3px', background: 'var(--accent-color)', transition: 'width 0.3s ease' }} />
                                        </div>
                                    )}
                                    <div style={{ display: 'flex', gap: '0.75rem' }}>
                                        {['idle', 'up-to-date', 'error', 'unavailable'].includes(updateStatus) && (
                                            <button onClick={async () => { setUpdateStatus('checking'); const r = await window.electron.checkForUpdate?.(); if (r?.status === 'unavailable') setUpdateStatus('unavailable'); else if (r?.status === 'error') setUpdateStatus('error'); }}
                                                style={{ padding: '0.6rem 1.2rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--hover-bg)', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                                <RefreshCw size={16} /> Check for Updates
                                            </button>
                                        )}
                                        {updateStatus === 'available' && updateInfo?.isManual && (
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    await window.electron?.openUpdateReleasePage?.(updateInfo?.releaseUrl);
                                                }}
                                                style={{ padding: '0.6rem 1.2rem', borderRadius: '8px', border: 'none', background: 'var(--accent-color)', color: 'white', cursor: 'pointer', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                                                <Download size={15} /> Open Release Page
                                            </button>
                                        )}
                                        {updateStatus === 'available' && !updateInfo?.isManual && (
                                            <button onClick={async () => { setUpdateStatus('downloading'); const r = await window.electron.downloadUpdate?.(); if (r?.status === 'error') setUpdateStatus('error'); }} style={{ padding: '0.6rem 1.2rem', borderRadius: '8px', border: 'none', background: 'var(--accent-color)', color: 'white', cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                                <Download size={15} /> Download Update
                                            </button>
                                        )}
                                        {updateStatus === 'ready' && (
                                            <button onClick={async () => await window.electron.installUpdate?.()} style={btn('#22c55e')}>
                                                <CheckCircle size={15} /> Install & Restart
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </>
                        )}

                    </motion.div>
                </AnimatePresence>
            </div>

        </DashboardLayout>

        {clearDbModal && isSuperadmin() && (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', backdropFilter: 'blur(4px)' }}>
                <motion.div
                    initial={{ opacity: 0, scale: 0.95, y: 20 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    style={{ background: 'var(--card-bg)', borderRadius: '16px', padding: '2rem', width: '100%', maxWidth: '460px', margin: '1rem', border: '1px solid var(--border-color)', boxShadow: '0 25px 60px rgba(0,0,0,0.5)' }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.25rem' }}>
                        <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'rgba(239,68,68,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <AlertTriangle size={20} color="#ef4444" />
                        </div>
                        <div>
                            <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#ef4444' }}>Confirm Database Clear</h3>
                            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>This action is permanent and cannot be undone.</p>
                        </div>
                    </div>
                    <p style={{ margin: '0 0 0.4rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)' }}>Step 1 — Enter your superadmin password</p>
                    <input type="password" placeholder="Your login password" value={clearDbPassword} onChange={e => setClearDbPassword(e.target.value)} style={{ ...input, marginBottom: '1.25rem' }} autoFocus />
                    <p style={{ margin: '0 0 0.4rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                        Step 2 — Type{' '}<code style={{ background: 'rgba(239,68,68,0.1)', color: '#ef4444', padding: '1px 6px', borderRadius: '4px', fontWeight: 700 }}>CLEAR {clearDbModal.section.toUpperCase()}</code>{' '}to confirm
                    </p>
                    <input type="text" placeholder={`CLEAR ${clearDbModal.section.toUpperCase()}`} value={clearDbConfirmText} onChange={e => setClearDbConfirmText(e.target.value)} style={{ ...input, marginBottom: '1rem', fontFamily: 'monospace', letterSpacing: '0.05em' }} />
                    {clearDbError && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#ef4444', fontSize: '0.85rem', marginBottom: '1rem', padding: '0.65rem', borderRadius: '8px', background: 'rgba(239,68,68,0.08)' }}>
                            <AlertTriangle size={14} /> {clearDbError}
                        </div>
                    )}
                    <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
                        <button onClick={() => setClearDbModal(null)} disabled={clearDbLoading} style={{ padding: '0.7rem 1.25rem', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', fontWeight: 600 }}>Cancel</button>
                        <button onClick={handleClearDatabaseConfirm} disabled={clearDbLoading} style={{ padding: '0.7rem 1.5rem', borderRadius: '8px', border: 'none', background: clearDbLoading ? '#94a3b8' : '#ef4444', color: '#fff', cursor: clearDbLoading ? 'not-allowed' : 'pointer', fontWeight: 700 }}>
                            {clearDbLoading ? 'Clearing...' : '⚠️ Yes, Clear Database'}
                        </button>
                    </div>
                </motion.div>
            </div>
        )}
        </>
    );
};

export default Settings;
