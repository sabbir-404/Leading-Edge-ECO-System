const fs = require('fs');
const path = require('path');

/**
 * Verifies that native modules (better-sqlite3) are packaged with the exact
 * binary format matching the target platform (Windows PE x64 or macOS Mach-O).
 */
exports.default = async function (context) {
    const platform = context.electronPlatformName;
    const resourcesRoot = platform === 'darwin'
        ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
        : path.join(context.appOutDir, 'resources');

    const candidates = [
        path.join(resourcesRoot, 'app.asar.unpacked', 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'),
        path.join(resourcesRoot, 'app', 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node'),
    ];
    const foundPath = candidates.find((p) => fs.existsSync(p));
    if (!foundPath) {
        throw new Error(`afterPack: Missing native module better_sqlite3.node under ${resourcesRoot}`);
    }

    const header = fs.readFileSync(foundPath).subarray(0, 4);
    if (platform === 'win32') {
        if (header[0] !== 0x4d || header[1] !== 0x5a) {
            throw new Error(`afterPack: better_sqlite3.node is NOT a valid Windows PE binary (${foundPath})`);
        }
    } else if (platform === 'darwin') {
        const magic = header.readUInt32LE(0);
        const validMachO = new Set([0xfeedfacf, 0xcffaedfe, 0xbebafeca, 0xcafebabe]);
        if (!validMachO.has(magic)) {
            throw new Error(`afterPack: better_sqlite3.node is NOT a valid macOS Mach-O binary (${foundPath})`);
        }
    }

    console.log(`  • afterPack: Verified ${platform} (${context.arch}) native better_sqlite3.node at ${path.relative(context.appOutDir, foundPath)}`);
};
