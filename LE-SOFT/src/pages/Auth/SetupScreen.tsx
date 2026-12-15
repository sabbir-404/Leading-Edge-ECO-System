import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Key, CheckCircle, XCircle, ShieldCheck } from 'lucide-react';
import logoBlack from '../../assets/logo-black.png';
import './Login.css';

const SetupScreen: React.FC = () => {
    const navigate = useNavigate();
    const [licenseKey, setLicenseKey] = useState('');
    
    const [validating, setValidating] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState(false);
    const [deviceId, setDeviceId] = useState('');

    useEffect(() => {
        localStorage.removeItem('supabase_admin_key');
        const existingLicense = localStorage.getItem('app_license_key');
        let active = true;
        Promise.all([
            window.electron?.getRuntimeEnvironment?.().catch(() => 'production'),
            window.electron?.checkLicense?.().catch(() => null),
        ]).then(([environment, licenseRes]) => {
            const mainProcessLicensed = licenseRes?.valid === true;
            // Production setup is not part of isolated development; once main-process
            // Ed25519 licensing is active, proceed straight to login.
            if (active && (environment === 'development' || mainProcessLicensed || existingLicense)) {
                navigate('/login');
            }
        }).catch(() => {
            if (active && existingLicense) navigate('/login');
        });

        // Fetch Device ID
        // @ts-ignore
        window.electron?.getDeviceId?.().then((id: string) => setDeviceId(id)).catch(console.error);
        return () => { active = false; };
    }, [navigate]);

    const handleSetup = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setValidating(true);

        try {
            // Step 1: Activate license — this also auto-decrypts the embedded
            // Supabase URL and anon key from the encrypted blobs in the app binary.
            // The user never needs to enter the project URL or anon key manually.
            // @ts-ignore
            const licRes = await window.electron.activateLicense(licenseKey.replace(/\s+/g, ''));
            if (!licRes?.success) {
                throw new Error(licRes?.error || 'Invalid License Key or activation failed');
            }

            // Success
            localStorage.setItem('app_license_key', licenseKey.trim());
            setSuccess(true);
            
            setTimeout(() => {
                navigate('/login');
            }, 1500);

        } catch (err: any) {
            setError(err.message || 'Setup Failed');
        } finally {
            setValidating(false);
        }
    };

    return (
        <div className="login-container dark">
            <div className="login-backdrop">
                <div className="blob blob-1"></div>
                <div className="blob blob-2"></div>
            </div>

            <motion.div 
                className="login-card"
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                style={{ maxWidth: '500px', width: '90%' }}
            >
                <div className="login-header" style={{ marginBottom: '1rem' }}>
                    <img src={logoBlack} alt="LE-SOFT Logo" className="login-logo" style={{ filter: 'invert(1)' }} />
                    <h2 style={{ fontSize: '1.5rem', marginTop: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                        <ShieldCheck size={24} color="#f59e0b" /> Required Setup
                    </h2>
                    <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Welcome to LE-SOFT! Enter your license key to activate this workstation.</p>
                </div>

                {error && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="login-error" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <XCircle size={16} /> {error}
                    </motion.div>
                )}

                {success && (
                    <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} style={{ background: 'rgba(34,197,94,0.1)', color: '#22c55e', padding: '12px', borderRadius: '8px', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                        <CheckCircle size={18} /> Setup Complete! Redirecting...
                    </motion.div>
                )}

                <form onSubmit={handleSetup} className="login-form">
                    <div className="input-group">
                        <label>License Key</label>
                        <div className="input-field">
                            <Key size={18} />
                            <input 
                                type="text" 
                                placeholder="XXXXX-XXXXX-XXXXX-XXXXX" 
                                value={licenseKey}
                                onChange={(e) => setLicenseKey(e.target.value)}
                                required
                            />
                        </div>
                    </div>

                    {deviceId && (
                        <div style={{ marginTop: '1rem', padding: '0.75rem', background: 'var(--card-bg)', border: '1px solid var(--border-color)', borderRadius: '8px', fontSize: '0.85rem', textAlign: 'center' }}>
                            <span style={{ color: 'var(--text-secondary)' }}>Device ID (for License Generation):</span>
                            <div style={{ fontWeight: 600, fontFamily: 'monospace', fontSize: '1.1rem', marginTop: '0.25rem', color: 'var(--text-primary)', userSelect: 'all', letterSpacing: '1px' }}>
                                {deviceId}
                            </div>
                        </div>
                    )}

                    <button type="submit" className="login-button" disabled={validating || success} style={{ background: '#f59e0b', marginTop: '1rem' }}>
                        {validating ? <div className="spinner"></div> : 'Initialize System'}
                    </button>
                </form>
            </motion.div>
        </div>
    );
};

export default SetupScreen;
