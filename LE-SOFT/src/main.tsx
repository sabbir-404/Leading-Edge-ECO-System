import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './providers/queryClient'
import { ThemeProvider } from './context/ThemeContext'
import App from './App.tsx'
import './index.css'

// ─────────────────────────────────────────────────────────────────────────────
// Production-Safe Global Error Listeners (Window onerror & Unhandled Rejection)
// ─────────────────────────────────────────────────────────────────────────────
window.onerror = (message, source, lineno, colno, error) => {
  try {
    (window as any).electron?.reportClientError?.({
      error: error || String(message),
      source: 'renderer',
      severity: 'error',
      operation: 'WINDOW_ONERROR',
      metadata: { file: source, line: lineno, col: colno }
    });
  } catch {}
};

window.addEventListener('unhandledrejection', (event) => {
  try {
    const error = event.reason instanceof Error
      ? event.reason
      : new Error(String(event.reason || 'Unhandled Promise Rejection'));
    (window as any).electron?.reportClientError?.({
      error,
      source: 'renderer',
      severity: 'error',
      operation: 'UNHANDLED_REJECTION'
    });
  } catch {}
});

ReactDOM.createRoot(document.getElementById('app')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <App />
        </HashRouter>
      </ThemeProvider>
    </QueryClientProvider>
  </React.StrictMode>,
)
