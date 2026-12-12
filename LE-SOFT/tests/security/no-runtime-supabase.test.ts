import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function collectSourceFiles(rootDir: string, extensions: string[]): string[] {
    if (!fs.existsSync(rootDir)) return [];
    const results: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'node_modules' || entry.name === 'vendor' || entry.name === 'dist') continue;
                walk(fullPath);
            } else if (extensions.some(ext => entry.name.endsWith(ext))) {
                results.push(fullPath);
            }
        }
    };
    walk(rootDir);
    return results;
}

describe('Zero Runtime Supabase Cloud Decommission Verification', () => {
    const repoRoot = process.cwd();
    const forbiddenLiveUrlOrKeyPattern = /https?:\/\/[a-z0-9-]+\.supabase\.co|sb_publishable_|sb_secret_/;

    it('contains zero live Supabase Cloud project URLs or publishable/secret keys in Desktop electron/ and src/', () => {
        const electronFiles = collectSourceFiles(path.join(repoRoot, 'electron'), ['.ts']);
        const srcFiles = collectSourceFiles(path.join(repoRoot, 'src'), ['.ts', '.tsx']);
        const allFiles = [...electronFiles, ...srcFiles];

        expect(allFiles.length).toBeGreaterThan(20);
        const violations: string[] = [];

        for (const filePath of allFiles) {
            const content = fs.readFileSync(filePath, 'utf8');
            if (forbiddenLiveUrlOrKeyPattern.test(content)) {
                violations.push(path.relative(repoRoot, filePath));
            }
        }
        for (const filePath of srcFiles) {
            const content = fs.readFileSync(filePath, 'utf8');
            if (/VITE_SUPABASE_|@supabase\/supabase-js/.test(content)) {
                violations.push(path.relative(repoRoot, filePath));
            }
        }

        expect(violations).toEqual([]);
    });

    it('contains zero active Supabase Cloud runtime auth/DB/function endpoints in isolated WordPress portal plugins when present', () => {
        const wpPluginsRoot = path.join(
            'C:',
            'Users',
            'sabbi',
            '.gemini',
            'antigravity',
            'brain',
            '8e3c2d51-150f-4dac-b27b-9780ad083cc0',
            'scratch',
            'wp_fix_head',
            'plugins'
        );

        if (!fs.existsSync(wpPluginsRoot)) {
            return;
        }

        const pluginDirs = ['le-make-sales-portal', 'le-portal-core'];
        const forbiddenWpPattern = /ildkkgjrolcjijwfokek|sb_publishable_|sb_secret_|supabase\.co|\/auth\/v1\/|\/functions\/v1\//;
        const violations: string[] = [];

        for (const pluginDir of pluginDirs) {
            const phpFiles = collectSourceFiles(path.join(wpPluginsRoot, pluginDir), ['.php']);
            expect(phpFiles.length).toBeGreaterThan(0);
            for (const filePath of phpFiles) {
                const content = fs.readFileSync(filePath, 'utf8');
                if (forbiddenWpPattern.test(content)) {
                    violations.push(path.relative(wpPluginsRoot, filePath));
                }
            }
        }

        expect(violations).toEqual([]);
    });
});
