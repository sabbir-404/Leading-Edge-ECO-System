import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { createHash } from 'crypto';
import { supabaseClient } from './supabase';

// ─── Machine ID (stable hardware fingerprint) ─────────────────────────────────
function getMachineId(): string {
    const idFile = path.join(app.getPath('userData'), '.device-id');
    if (fs.existsSync(idFile)) {
        return fs.readFileSync(idFile, 'utf-8').trim();
    }
    // Generate a stable ID from hostname + platform + username
    const raw = `${os.hostname()}-${os.platform()}-${os.userInfo().username}`;
    const id = createHash('sha256').update(raw).digest('hex').substring(0, 32);
    fs.mkdirSync(path.dirname(idFile), { recursive: true });
    fs.writeFileSync(idFile, id, 'utf-8');
    return id;
}

export const DEVICE_ID = getMachineId();
export const DEVICE_NAME = os.hostname();

async function hasAuthenticatedSupabaseSession(): Promise<boolean> {
    try {
        const { data, error } = await supabaseClient?.auth.getSession() || { data: null, error: new Error('Supabase client unavailable') };
        return !error && !!data.session?.access_token;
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

// ─── Register/update device session in Supabase ───────────────────────────────
export async function registerDevice(username?: string): Promise<void> {
    if (!supabaseClient || !(await hasAuthenticatedSupabaseSession())) return;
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

    const { error } = await supabaseClient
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
    if (!supabaseClient || !(await hasAuthenticatedSupabaseSession())) return;
    const { error } = await supabaseClient
        .from('device_sessions')
        .update({ is_backup_node: isBackup })
        .eq('device_id', DEVICE_ID);

    if (error) console.error('[DEVICE] Failed to update backup node status:', error.message);
    else console.log(`[DEVICE] Backup node: ${isBackup}`);
}

// ─── Get all connected devices ───────────────────────────────────────────────
export async function getConnectedDevices(): Promise<any[]> {
    if (!supabaseClient || !(await hasAuthenticatedSupabaseSession())) return [];
    const { data, error } = await supabaseClient
        .from('device_sessions')
        .select('*')
        .order('last_seen', { ascending: false });

    if (error) {
        console.error('[DEVICE] Failed to fetch devices:', error.message);
        return [];
    }
    return data || [];
}

// ─── Heartbeat — keep session alive ──────────────────────────────────────────
export function startHeartbeat(intervalMs = 60_000): NodeJS.Timeout {
    return setInterval(async () => {
        if (!supabaseClient || !(await hasAuthenticatedSupabaseSession())) return;
        await supabaseClient
            .from('device_sessions')
            .update({ last_seen: new Date().toISOString() })
            .eq('device_id', DEVICE_ID);
    }, intervalMs);
}

// ─── Listen for Global System Broadcasts ─────────────────────────────────────
export function startBroadcastListener(): void {
    if (!supabaseClient) return;
    supabaseClient.channel('system_broadcasts')
        .on('broadcast', { event: 'force-update' }, () => {
            console.log('[DEVICE] Received Global Force Update Signal');
            try {
                autoUpdater.checkForUpdates();
                // We don't downloadUpdate() immediately because Mac unsigned logic 
                // requires the renderer to manually process the info.
                // autoUpdater's update-available event will automatically notify the UI.
            } catch (e) {
                console.warn('[DEVICE] autoUpdater trigger failed', e);
            }
        })
        .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
                console.log('[DEVICE] Listening to global system broadcasts');
            }
        });
}
