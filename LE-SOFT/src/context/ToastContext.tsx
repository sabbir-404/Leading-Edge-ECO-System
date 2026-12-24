import React, { createContext, useContext, useState, useCallback, useEffect, useRef, ReactNode } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, CheckCircle, AlertCircle, Info, AlertTriangle } from 'lucide-react';

type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface ToastOptions {
    durationMs?: number;
    actionLabel?: string;
    onClick?: () => void;
}

interface Toast {
    id: number;
    message: string;
    type: ToastType;
    actionLabel?: string;
    onClick?: () => void;
}

interface ToastContextType {
    showToast: (message: string, type?: ToastType, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const toastCounter = useRef(0);
    const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

    const removeToast = useCallback((id: number) => {
        const timer = timersRef.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
        setToasts(prev => prev.filter(t => t.id !== id));
    }, []);

    const showToast = useCallback((message: string, type: ToastType = 'info', options?: ToastOptions) => {
        const id = ++toastCounter.current;
        const duration = typeof options?.durationMs === 'number' && options.durationMs > 0
            ? options.durationMs
            : (options?.onClick ? 15000 : 5000);
        setToasts(prev => [...prev.slice(-3), {
            id,
            message,
            type,
            actionLabel: options?.actionLabel,
            onClick: options?.onClick,
        }]);
        const timer = setTimeout(() => {
            removeToast(id);
        }, duration);
        timersRef.current.set(id, timer);
    }, [removeToast]);

    useEffect(() => {
        const timers = timersRef.current;
        return () => {
            timers.forEach((timer) => clearTimeout(timer));
            timers.clear();
        };
    }, []);

    // Override global window.alert to use Toast system
    useEffect(() => {
        const originalAlert = window.alert;
        window.alert = (message?: any) => {
            if (!message) return;
            const strMsg = String(message);
            const lowerMsg = strMsg.toLowerCase();

            let type: ToastType = 'info';
            if (lowerMsg.includes('success') || lowerMsg.includes('saved') || lowerMsg.includes('created') || lowerMsg.includes('updated')) {
                type = 'success';
            } else if (lowerMsg.includes('fail') || lowerMsg.includes('error') || lowerMsg.includes('invalid') || lowerMsg.includes('cannot')) {
                type = 'error';
            } else if (lowerMsg.includes('warn') || lowerMsg.includes('attention') || lowerMsg.includes('select')) {
                type = 'warning';
            }

            showToast(strMsg, type);
        };

        return () => {
            window.alert = originalAlert;
        };
    }, [showToast]);

    return (
        <ToastContext.Provider value={{ showToast }}>
            {children}
            <div style={{ position: 'fixed', bottom: '20px', right: '20px', zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '10px', pointerEvents: 'none' }}>
                <AnimatePresence>
                    {toasts.map(toast => {
                        const isClickable = typeof toast.onClick === 'function';
                        return (
                            <motion.div
                                key={toast.id}
                                role={toast.type === 'error' ? 'alert' : 'status'}
                                tabIndex={isClickable ? 0 : undefined}
                                initial={{ opacity: 0, x: 50, scale: 0.9 }}
                                animate={{ opacity: 1, x: 0, scale: 1 }}
                                exit={{ opacity: 0, x: 20, scale: 0.9 }}
                                onClick={() => {
                                    if (!isClickable) return;
                                    const handler = toast.onClick;
                                    removeToast(toast.id);
                                    handler?.();
                                }}
                                onKeyDown={(e) => {
                                    if (!isClickable) return;
                                    if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        const handler = toast.onClick;
                                        removeToast(toast.id);
                                        handler?.();
                                    }
                                }}
                                style={{
                                    pointerEvents: 'auto',
                                    cursor: isClickable ? 'pointer' : 'default',
                                    background: 'var(--card-bg)',
                                    color: 'var(--text-primary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: '12px',
                                    padding: '12px 16px',
                                    boxShadow: '0 10px 25px rgba(0,0,0,0.22)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '12px',
                                    minWidth: '300px',
                                    maxWidth: '450px',
                                    borderLeft: `6px solid ${
                                        toast.type === 'success' ? '#22c55e' :
                                        toast.type === 'error' ? '#ef4444' :
                                        toast.type === 'warning' ? '#f59e0b' : '#3b82f6'
                                    }`
                                }}
                            >
                                <div style={{ color:
                                    toast.type === 'success' ? '#22c55e' :
                                    toast.type === 'error' ? '#ef4444' :
                                    toast.type === 'warning' ? '#f59e0b' : '#3b82f6'
                                }}>
                                    {toast.type === 'success' && <CheckCircle size={20} />}
                                    {toast.type === 'error' && <AlertCircle size={20} />}
                                    {toast.type === 'warning' && <AlertTriangle size={20} />}
                                    {toast.type === 'info' && <Info size={20} />}
                                </div>
                                <div style={{ flex: 1, fontSize: '0.9rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                                    <div>{toast.message}</div>
                                    {isClickable && toast.actionLabel && (
                                        <div style={{ fontSize: '0.76rem', color: 'var(--accent-color)', fontWeight: 700, marginTop: '3px' }}>
                                            {toast.actionLabel} →
                                        </div>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    aria-label="Dismiss notification"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        removeToast(toast.id);
                                    }}
                                    style={{ background: 'none', border: 'none', cursor: 'pointer', opacity: 0.75, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', padding: '4px', borderRadius: '6px' }}
                                >
                                    <X size={16} />
                                </button>
                            </motion.div>
                        );
                    })}
                </AnimatePresence>
            </div>
        </ToastContext.Provider>
    );
};

export const useToast = () => {
    const context = useContext(ToastContext);
    if (!context) {
        throw new Error('useToast must be used within a ToastProvider');
    }
    return context;
};
