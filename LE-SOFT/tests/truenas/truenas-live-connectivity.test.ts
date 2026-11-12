import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// Force production environment so DatabaseFailoverEngine and supabase.ts accept TrueNAS host
process.env.LE_SOFT_ENVIRONMENT = 'production';

// Mock electron app.getPath('userData') to point to AppData/Roaming/le-soft
import { app } from 'electron';
if (app && (app as any).getPath && (app as any).getPath.mockReturnValue) {
    (app as any).getPath.mockImplementation((name: string) => {
        if (name === 'userData') {
            return path.join(process.env.APPDATA || '', 'le-soft');
        }
        return process.env.APPDATA || '';
    });
}

import { _setSafeStorageForTesting } from '../../electron/secure-storage';

// Enable mock safeStorage for Node.js test execution
_setSafeStorageForTesting({
    isEncryptionAvailable: () => true,
    encryptString: (str: string) => Buffer.from(str, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8')
});

import { 
    reinitSupabaseClients, 
    failoverEngine, 
    nasClient, 
    supabase,
    dbReadyPromise
} from '../../electron/supabase';

describe('TrueNAS Live Database Connectivity & Failover Engine Verification', () => {
    it('successfully connects to TrueNAS via DatabaseFailoverEngine and queries MAKE tables', async () => {
        const cfgPath = path.join(process.env.APPDATA || '', 'le-soft', 'supabase-config.json');
        expect(fs.existsSync(cfgPath)).toBe(true);

        // Reinitialize all clients using the official supabase.ts initialization
        reinitSupabaseClients();

        // Wait for the startup connectivity check to settle
        const startupOk = await dbReadyPromise;
        console.log('Startup checkNasConnectivity result (via dbReadyPromise):', startupOk);

        // Await verifyAndRecoverNas to transition from 'recovering' to 'healthy'
        const recovered = await failoverEngine.verifyAndRecoverNas();
        console.log('failoverEngine.verifyAndRecoverNas result:', recovered);
        expect(recovered).toBe(true);

        // Assert engine status
        const status = failoverEngine.getStatus();
        console.log('Verified Engine Status:\n', JSON.stringify(status, null, 2));

        expect(status.circuitState).toBe('healthy');
        expect(status.activeTarget).toBe('nas');
        expect(status.connectionTier).toBe('nas_public');
        expect(status.isNasReachable).toBe(true);

        // Execute non-mutating queries on make_products, make_product_categories, make_product_sizes
        // Note: failoverEngine is the active authority, and supabase proxies to NAS
        const productsRes = await supabase.from('make_products').select('id, product_code, product_name').limit(5);
        console.log('make_products query: error =', productsRes.error, ', rows =', productsRes.data?.length);
        expect(productsRes.error).toBeNull();
        expect(Array.isArray(productsRes.data)).toBe(true);
        console.log('Sample products from TrueNAS:', productsRes.data);

        const categoriesRes = await supabase.from('make_product_categories').select('id, name').order('id', { ascending: true });
        console.log('make_product_categories query: error =', categoriesRes.error, ', count =', categoriesRes.data?.length);
        expect(categoriesRes.error).toBeNull();
        expect(categoriesRes.data?.length).toBeGreaterThan(0);
        console.log('Categories from TrueNAS:', categoriesRes.data);

        const sizesRes = await supabase.from('make_product_sizes').select('id, size_label, length, width, height').limit(5);
        console.log('make_product_sizes query: error =', sizesRes.error, ', count =', sizesRes.data?.length);
        expect(sizesRes.error).toBeNull();
        expect(Array.isArray(sizesRes.data)).toBe(true);
        console.log('Sizes from TrueNAS:', sizesRes.data);
    }, 30000);
});
