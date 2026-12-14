import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Lock, User, Eye, EyeOff, Moon, Sun, Server, ShieldAlert, CheckCircle2, X } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useToast } from '../../context/ToastContext';
import logoBlack from '../../assets/logo-black.png';
import logoWhite from '../../assets/logo-white.png';
import './Login.css';

interface LoginProps {
  onLoginSuccess?: () => void;
}

interface PreloginConnectionStatus {
  environment: string;
  activeNasUrl: string | null;
  connectionTier: string;
  isNasReachable: boolean;
  nasAuthorizationError: boolean;
  nasJwtStatus: string;
  nasJwtDetail: string;
  hasValidNasJwt: boolean;
  hasCfAccess: boolean;
  cfAccessClientIdConfigured: boolean;
  nasTunnelUrl: string;
  nasUrl: string;
  enrollmentServiceReachable?: boolean;
  enrollmentEnabled?: boolean;
  hasStoredEnrollment?: boolean;
  autoProvisioningReady?: boolean;
  canBootstrapConnection: boolean;
}

const Login: React.FC<LoginProps> = ({ onLoginSuccess }) => {
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { showToast } = useToast();
  
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [appVersion, setAppVersion] = useState('1.9.2');

  const [connStatus, setConnStatus] = useState<PreloginConnectionStatus | null>(null);
  const [showConnSetup, setShowConnSetup] = useState(false);
  const [savingConn, setSavingConn] = useState(false);
  const [connError, setConnError] = useState('');
  const [tunnelUrl, setTunnelUrl] = useState('https://db.lenas.me');
  const [directUrl, setDirectUrl] = useState('');
  const [cfClientId, setCfClientId] = useState('');
  const [cfClientSecret, setCfClientSecret] = useState('');
  const [nasJwtToken, setNasJwtToken] = useState('');

  const refreshConnectionStatus = useCallback(async () => {
    try {
      const status = await window.electron?.getPreloginConnectionStatus?.();
      if (status) {
        setConnStatus(status);
        if (status.nasTunnelUrl) setTunnelUrl(status.nasTunnelUrl);
        if (status.nasUrl) setDirectUrl(status.nasUrl);
      }
    } catch {
      // Non-Electron or pre-IPC fallback
    }
  }, []);

  useEffect(() => {
    localStorage.removeItem('supabase_admin_key');
    const existingLicense = localStorage.getItem('app_license_key');
    let active = true;
    Promise.all([
      window.electron?.getRuntimeEnvironment?.().catch(() => 'production'),
      window.electron?.checkLicense?.().catch(() => null),
    ]).then(([environment, licenseRes]) => {
      const mainProcessLicensed = licenseRes?.valid === true;
      // Local development uses the isolated local PostgREST stack and synthetic
      // development accounts; production trusts main-process Ed25519 license.json.
      if (active && environment !== 'development' && !mainProcessLicensed && !existingLicense) {
        navigate('/setup');
      }
    }).catch(() => {
      if (active && !existingLicense) navigate('/setup');
    });
    return () => { active = false; };
  }, [navigate]);

  useEffect(() => {
    let active = true;
    window.electron?.getAppVersion?.()
      .then((version) => {
        if (active && version) setAppVersion(version);
      })
      .catch(() => undefined);
    void refreshConnectionStatus();
    return () => { active = false; };
  }, [refreshConnectionStatus]);

  const handleSaveWorkstationConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnError('');
    setSavingConn(true);
    try {
      const res = await window.electron?.saveInitialWorkstationConfig?.({
        nasTunnelUrl: tunnelUrl.trim() || undefined,
        nasUrl: directUrl.trim() || undefined,
        cfAccessClientId: cfClientId.trim() || undefined,
        cfAccessClientSecret: cfClientSecret.trim() || undefined,
        nasJwtToken: nasJwtToken.trim() || undefined,
      });
      if (!res?.success) {
        setConnError(res?.error || 'Could not save TrueNAS connection settings.');
        return;
      }
      // Clear secret fields from renderer state immediately after handing off to safeStorage
      setCfClientSecret('');
      setNasJwtToken('');
      if (res.status) {
        setConnStatus(res.status);
      } else {
        await refreshConnectionStatus();
      }
      setShowConnSetup(false);
      setError('');
      showToast('TrueNAS server connection saved securely', 'success');
    } catch (err: any) {
      setConnError(err?.message || 'Failed to save server connection settings.');
    } finally {
      setSavingConn(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      // @ts-ignore
      const result = await window.electron.authenticateUser({ username: email, password });
      setLoading(false);
      if (result?.success && result.user) {
        localStorage.setItem('user', JSON.stringify(result.user));
        const roleToSave = result.user?.role || 'admin';
        localStorage.setItem('user_role', roleToSave);
        // BUG-10 fix: always serialize permissions as a proper JSON string.
        // The backend now returns an object, but guard against legacy string responses.
        const permsRaw = result.user.permissions;
        const permsStr = (typeof permsRaw === 'object' && permsRaw !== null)
            ? JSON.stringify(permsRaw)
            : (typeof permsRaw === 'string' ? permsRaw : '{}');
        localStorage.setItem('user_permissions', permsStr);
        const nameToSave = result.user.full_name || result.user.username || 'Admin';
        localStorage.setItem('user_name', nameToSave);
        localStorage.setItem('user_id', String(result.user.id || 0));
        if (result.licenseWarning) {
            localStorage.setItem('license_warning', result.licenseWarning);
        } else {
            localStorage.removeItem('license_warning');
        }

        if (result.offlineMode) {
            showToast('Offline login — limited features', 'warning');
        } else {
            showToast('Login successful', 'success');
        }

        navigate('/dashboard');
        onLoginSuccess?.();
      } else {
        setError(result?.error || 'Invalid credentials');
        if (result?.errorCode === 'NAS_JWT_INVALID' || result?.errorCode === 'CF_ACCESS_DENIED' || result?.errorCode === 'NAS_NOT_CONFIGURED') {
          void refreshConnectionStatus();
        }
      }
    } catch (err) {
      setLoading(false);
      setError('Login failed. Please try again.');
    }
  };

  const isDevSandbox = connStatus?.environment === 'development';
  const isAutoReady = Boolean(connStatus && !isDevSandbox && (connStatus.autoProvisioningReady || (connStatus.hasValidNasJwt && !connStatus.nasAuthorizationError)));
  const showAdminDiagnosticsLink = Boolean(connStatus && !isDevSandbox && connStatus.canBootstrapConnection && !isAutoReady);

  return (
    <div className={`login-container ${theme}`}>
      <div className="login-backdrop">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
      </div>

      <motion.div 
        className="login-card"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
      >
        <div className="theme-toggle" onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
        </div>

        <div className="login-header">
          <img 
            src={theme === 'dark' ? logoWhite : logoBlack} 
            alt="Leading Edge" 
            className="login-logo" 
          />
          <h1>Welcome Back</h1>
          <p>Sign in to access LE SOFT</p>
        </div>

        {connStatus && (
          <div className={`login-env-banner ${isDevSandbox ? 'env-dev' : isAutoReady ? 'env-prod' : 'env-neutral'}`}>
            <div className="login-env-banner-row">
              {isDevSandbox ? (
                <ShieldAlert size={15} />
              ) : isAutoReady ? (
                <CheckCircle2 size={15} />
              ) : (
                <Server size={15} />
              )}
              <span>
                {isDevSandbox
                  ? `Development Sandbox (${connStatus.activeNasUrl || 'http://127.0.0.1:3001'}) — synthetic dev accounts only`
                  : connStatus.hasValidNasJwt && connStatus.isNasReachable && !connStatus.nasAuthorizationError
                  ? 'TrueNAS Production — Connected'
                  : connStatus.enrollmentEnabled
                  ? 'TrueNAS Production — Ready (Automatic Enrollment)'
                  : connStatus.hasValidNasJwt
                  ? 'TrueNAS Production — Offline Mode Ready'
                  : 'TrueNAS Production — Automatic Enrollment Pending'}
              </span>
            </div>
          </div>
        )}

        <form onSubmit={handleLogin} className="login-form">
          {error && <div className="error-message">{error}</div>}

          <div className="input-group">
            <User size={20} className="input-icon" />
            <input 
              type="text" 
              placeholder="Email / Username" 
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="input-group">
            <Lock size={20} className="input-icon" />
            <input 
              type={showPassword ? "text" : "password"} 
              placeholder="Password" 
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button 
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>

          <motion.button 
            type="submit" 
            className="login-btn"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            disabled={loading}
          >
            {loading ? <span className="loader"></span> : 'Sign In'}
          </motion.button>
        </form>

        <div className="login-footer">
          <p>Protected by <strong>Leading Edge Security</strong></p>
          <p className="version">v{appVersion}</p>
          {showAdminDiagnosticsLink && (
            <button
              type="button"
              className="login-admin-diag-link"
              onClick={() => {
                setConnError('');
                setShowConnSetup(true);
              }}
            >
              Server Connection Diagnostics (Admin)
            </button>
          )}
        </div>
      </motion.div>

      {showConnSetup && (
        <div className="login-modal-backdrop" role="dialog" aria-modal="true" aria-label="Configure TrueNAS Server Connection">
          <div className="login-modal-card">
            <div className="login-modal-header">
              <div>
                <h2><Server size={18} /> Workstation TrueNAS Setup</h2>
                <p>Credentials are encrypted into OS secure storage and never shared with the renderer.</p>
              </div>
              <button type="button" className="login-modal-close" onClick={() => setShowConnSetup(false)} aria-label="Close">
                <X size={18} />
              </button>
            </div>

            {connError && <div className="error-message">{connError}</div>}

            <form onSubmit={handleSaveWorkstationConnection} className="login-conn-form">
              <label>
                <span>TrueNAS Database Tunnel URL</span>
                <input
                  type="text"
                  value={tunnelUrl}
                  onChange={(e) => setTunnelUrl(e.target.value)}
                  placeholder="https://db.lenas.me"
                  spellCheck={false}
                />
              </label>

              <label>
                <span>Cloudflare Access Client ID (optional on LAN/Tailscale)</span>
                <input
                  type="text"
                  value={cfClientId}
                  onChange={(e) => setCfClientId(e.target.value)}
                  placeholder={connStatus?.cfAccessClientIdConfigured ? 'Configured — leave blank to keep' : 'CF-Access-Client-Id'}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              <label>
                <span>Cloudflare Access Client Secret</span>
                <input
                  type="password"
                  value={cfClientSecret}
                  onChange={(e) => setCfClientSecret(e.target.value)}
                  placeholder={connStatus?.hasCfAccess ? 'Saved securely — enter to update' : 'CF-Access-Client-Secret'}
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </label>

              <label>
                <span>TrueNAS Database JWT (nas_authenticated)</span>
                <input
                  type="password"
                  value={nasJwtToken}
                  onChange={(e) => setNasJwtToken(e.target.value)}
                  placeholder={connStatus?.hasValidNasJwt ? 'Saved securely — enter to rotate' : 'Paste HS256 nas_authenticated JWT'}
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </label>

              <label>
                <span>Direct / Tailscale URL (optional)</span>
                <input
                  type="text"
                  value={directUrl}
                  onChange={(e) => setDirectUrl(e.target.value)}
                  placeholder="http://100.88.85.6:3001"
                  spellCheck={false}
                />
              </label>

              <div className="login-conn-actions">
                <button type="button" className="login-conn-cancel" onClick={() => setShowConnSetup(false)} disabled={savingConn}>
                  Cancel
                </button>
                <button type="submit" className="login-conn-save" disabled={savingConn}>
                  {savingConn ? 'Saving…' : 'Save & Connect'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default Login;
