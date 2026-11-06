import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [react()],
    base: './', // Important for Electron to find assets
    build: {
        outDir: 'resource',
        emptyOutDir: true,
    },
    server: {
        // Match the launcher's port probe and Electron's dev URL. Binding
        // explicitly avoids localhost resolving to IPv6 while the launcher
        // checks IPv4, which could otherwise select an occupied port.
        host: '127.0.0.1',
        port: Number(process.env.VITE_PORT) || 5173,
        strictPort: true,
        watch: {
            ignored: ['**/release/**', '**/dist/**', '**/scratch/**']
        }
    }
})
