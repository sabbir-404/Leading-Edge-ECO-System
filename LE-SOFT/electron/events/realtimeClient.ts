import { BrowserWindow } from 'electron';
import { eventBus } from './eventBus';

/**
 * realtimeClient.ts — Local Event Bus & Window Broadcast Bridge
 *
 * Supabase Realtime WebSockets are decommissioned. Internal UI refresh
 * notifications are emitted locally after TrueNAS PostgREST mutations
 * and periodic polling cycles.
 */

export class SupabaseRealtimeEngine {
    private static initialized = false;

    static init(_client?: any) {
        if (this.initialized) return;
        this.initialized = true;
        console.log('[RealtimeEngine] Supabase Realtime disabled; using TrueNAS PostgREST polling and local eventBus.');
    }

    static emitTableUpdate(table: string, eventType: 'INSERT' | 'UPDATE' | 'DELETE' = 'UPDATE', record: any = {}) {
        eventBus.publish(`${table}_${eventType}` as any, record?.id || 0, record);
        try {
            BrowserWindow.getAllWindows().forEach((win) => {
                if (!win.isDestroyed()) {
                    win.webContents.send('data-updated', table);
                    win.webContents.send('realtime-db-event', { table, eventType, record });
                }
            });
        } catch (err) {
            console.warn('[RealtimeEngine] Failed to broadcast to renderer window:', err);
        }
    }
}
