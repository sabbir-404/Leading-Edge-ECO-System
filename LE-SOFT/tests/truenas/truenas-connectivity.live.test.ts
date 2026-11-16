import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { _setSafeStorageForTesting } from '../../electron/secure-storage';

/**
 * Genuine Live TrueNAS Connectivity & Read-Only Schema Verification.
 * Excluded from default unit suite (`vitest.config.ts`) and run explicitly via:
 *   npm run test:live:truenas
 */
describe('TrueNAS Live Database Connectivity & Failover Engine Verification', () => {
    it('successfully connects to live TrueNAS via DatabaseFailoverEngine and queries MAKE tables (READ-ONLY)', async () => {
        if (process.env.LE_RUN_LIVE_NAS_E2E !== '1') {
            throw new Error('Explicit opt-in required: run via `npm run test:live:truenas`.');
        }

        process.env.LE_SOFT_ENVIRONMENT = 'production';
        if (app && (app as any).getPath?.mockReturnValue) {
            (app as any).getPath.mockImplementation((name: string) => {
                if (name === 'userData') {
                    return path.join(process.env.APPDATA || '', 'le-soft');
                }
                return process.env.APPDATA || '';
            });
        }

        _setSafeStorageForTesting({
            isEncryptionAvailable: () => true,
            encryptString: (str: string) => Buffer.from(str, 'utf8'),
            decryptString: (buf: Buffer) => buf.toString('utf8')
        });

        const cfgPath = path.join(process.env.APPDATA || '', 'le-soft', 'supabase-config.json');
        expect(fs.existsSync(cfgPath)).toBe(true);

        const { reinitSupabaseClients, failoverEngine, supabase, dbReadyPromise } = await import('../../electron/supabase');
        reinitSupabaseClients();

        await dbReadyPromise;
        const recovered = await failoverEngine.verifyAndRecoverNas();
        expect(recovered).toBe(true);

        const status = failoverEngine.getStatus();
        expect(status.circuitState).toBe('healthy');
        expect(status.activeTarget).toBe('nas');
        expect(status.isNasReachable).toBe(true);

        const productsRes = await supabase.from('make_products').select('id, product_code, product_name').limit(5);
        expect(productsRes.error).toBeNull();
        expect(Array.isArray(productsRes.data)).toBe(true);

        const categoriesRes = await supabase.from('make_product_categories').select('id, name').order('id', { ascending: true });
        expect(categoriesRes.error).toBeNull();
        expect(categoriesRes.data?.length).toBeGreaterThan(0);

        const sizesRes = await supabase.from('make_product_sizes').select('id, size_label, length, width, height').limit(5);
        expect(sizesRes.error).toBeNull();
        expect(Array.isArray(sizesRes.data)).toBe(true);

        failoverEngine.stopBackgroundMonitoring();
    }, 30000);
});
