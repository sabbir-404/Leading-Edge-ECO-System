import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { createHash } from 'crypto';
import { nasClient } from './supabase';
import { SessionManager } from './session-manager';

// ─── Machine ID (stable hardware fingerprint) ─────────────────────────────────
function getMachineId(): string {
    const idFile = path.join(app.getPath('userData'), '.device-id');
    if (fs.existsSync(idFile)) {
        return fs.readFileSync(idFile, 'utf-8').trim();
    }
    const raw = `${os.hostname()}-${os.platform()}-${os.userInfo().username}`;
    const id = createHash('sha256').update(raw).digest('hex').substring(0, 32);
    fs.mkdirSync(path.dirname(idFile), { recursive: true });
    fs.writeFileSync(idFile, id, 'utf-8');
    return id;
}

export const DEVICE_ID = getMachineId();
export const DEVICE_NAME = os.hostname();

function hasActiveOperatorSession(): boolean {
    try {
        return !!SessionManager.getSession() && !!nasClient;
    } catch {
        return false;
    }
}
export const DEVICE_PLATFORM = os.platform();

// ─── Get local IP address ─────────────────────────────────────────────────────
function getLocalIP(): string {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name] || []) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return '127.0.0.1';
}

// ─── Register/update device session in TrueNAS PostgREST ──────────────────────
export async function registerDevice(username?: string): Promise<void> {
    if (!nasClient || !hasActiveOperatorSession()) return;
    const { version } = JSON.parse(
        fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf-8')
    );

    const payload = {
        device_id: DEVICE_ID,
        device_name: DEVICE_NAME,
        ip_address: getLocalIP(),
        platform: DEVICE_PLATFORM,
        app_version: version,
        last_seen: new Date().toISOString(),
        ...(username ? { username } : {}),
    };

    const { error } = await nasClient
        .from('device_sessions')
        .upsert(payload, { onConflict: 'device_id' });

    if (error) {
        console.warn('[DEVICE] Could not register device session:', error.message);
    } else {
        console.log('[DEVICE] Session registered →', DEVICE_NAME, getLocalIP());
    }
}

// ─── Set/unset this device as backup node ────────────────────────────────────
export async function setBackupNode(isBackup: boolean): Promise<void> {
    if (!nasClient || !hasActiveOperatorSession()) return;
    const { error } = await nasClient
        .from('device_sessions')
        .update({ is_backup_node: isBackup })
        .eq('device_id', DEVICE_ID);

    if (error) console.error('[DEVICE] Failed to update backup node status:', error.message);
    else console.log(`[DEVICE] Backup node: ${isBackup}`);
}

// ─── Get all connected devices ───────────────────────────────────────────────
export async function getConnectedDevices(): Promise<any[]> {
    if (!nasClient || !hasActiveOperatorSession()) return [];
    const { data, error } = await nasClient
        .from('device_sessions')
        .select('*')
        .order('last_seen', { ascending: false });

    if (error) {
        console.error('[DEVICE] Failed to fetch devices:', error.message);
        return [];
    }
    return data || [];
}

let heartbeatTimer: NodeJS.Timeout | null = null;
let broadcastTimer: NodeJS.Timeout | null = null;
let lastBroadcastId = 0;

// ─── Heartbeat — keep session alive ──────────────────────────────────────────
export function startHeartbeat(intervalMs = 60_000): NodeJS.Timeout {
    stopHeartbeat();
    heartbeatTimer = setInterval(async () => {
        if (!nasClient || !hasActiveOperatorSession()) return;
        await nasClient
            .from('device_sessions')
            .update({ last_seen: new Date().toISOString() })
            .eq('device_id', DEVICE_ID);
    }, intervalMs);
    if (typeof (heartbeatTimer as any)?.unref === 'function') {
        (heartbeatTimer as any).unref();
    }
    return heartbeatTimer;
}

export function stopHeartbeat(): void {
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
    if (broadcastTimer) {
        clearInterval(broadcastTimer);
        broadcastTimer = null;
    }
}

// ─── Poll TrueNAS system_broadcasts table (replaces Supabase Realtime) ───────
export function startBroadcastListener(pollIntervalMs = 60_000): void {
    if (broadcastTimer) {
        clearInterval(broadcastTimer);
        broadcastTimer = null;
    }
    const startedAtIso = new Date().toISOString();
    broadcastTimer = setInterval(async () => {
        if (!nasClient || !hasActiveOperatorSession()) return;
        try {
            const { data, error } = await nasClient
                .from('system_broadcasts')
                .select('id, event, created_at')
                .gt('created_at', startedAtIso)
                .gt('id', lastBroadcastId)
                .order('id', { ascending: false })
                .limit(5);
            if (error || !Array.isArray(data) || data.length === 0) return;

            for (const row of data) {
                if (Number(row.id) > lastBroadcastId) {
                    lastBroadcastId = Number(row.id);
                }
                if (row.event === 'force-update') {
                    console.log('[DEVICE] Received Global Force Update Signal from TrueNAS broadcast #' + row.id);
                    try {
                        autoUpdater.checkForUpdates();
                    } catch (e) {
                        console.warn('[DEVICE] autoUpdater trigger failed', e);
                    }
                    break;
                }
            }
        } catch {}
    }, pollIntervalMs);
    if (typeof (broadcastTimer as any)?.unref === 'function') {
        (broadcastTimer as any).unref();
    }
}
