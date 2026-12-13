const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const coreDir = path.join(root, 'core');
fs.mkdirSync(coreDir, { recursive: true });

const common = {
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    logLevel: 'info',
};

try {
    esbuild.buildSync({
        ...common,
        entryPoints: [path.join(root, 'electron', 'main.ts')],
        external: [
            'electron',
            'better-sqlite3',
            'mysql2',
            'bcryptjs',
            'electron-updater',
            'sharp',
        ],
        outfile: path.join(coreDir, 'app-main.cjs'),
    });

    esbuild.buildSync({
        ...common,
        entryPoints: [path.join(root, 'electron', 'preload.ts')],
        external: ['electron'],
        outfile: path.join(coreDir, 'preload.cjs'),
    });

    fs.copyFileSync(
        path.join(root, 'electron', 'bootstrap.cjs'),
        path.join(coreDir, 'main.cjs')
    );
} catch (error) {
    console.error('[build-electron-main] Failed to bundle Electron main/preload:', error && error.message ? error.message : error);
    process.exit(1);
}
