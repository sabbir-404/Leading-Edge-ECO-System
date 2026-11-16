const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const target = (process.argv[2] || 'all').toLowerCase();
const extraArgs = process.argv.slice(3);

const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
const env = { ...process.env };

let files = [];
if (target === 'telemetry') {
    files = ['tests/telemetry/telemetry-cloud.live.test.ts'];
    env.RUN_LIVE_TELEMETRY_TESTS = '1';
    env.NODE_ENV = 'test';
    env.LE_SOFT_ENVIRONMENT = 'testing';
} else if (target === 'truenas') {
    files = ['tests/truenas/truenas-connectivity.live.test.ts'];
    env.LE_RUN_LIVE_NAS_E2E = '1';
    env.LE_SOFT_ENVIRONMENT = 'production';
} else if (target === 'all') {
    files = [
        'tests/telemetry/telemetry-cloud.live.test.ts',
        'tests/truenas/truenas-connectivity.live.test.ts',
    ];
    env.RUN_LIVE_TELEMETRY_TESTS = '1';
    env.LE_RUN_LIVE_NAS_E2E = '1';
} else {
    console.error(`Unknown live suite target "${target}". Expected: telemetry | truenas | all`);
    process.exit(1);
}

const child = spawn(process.execPath, [vitest, 'run', '--config', 'vitest.live.config.ts', ...files, ...extraArgs], {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
});

child.on('error', (error) => {
    console.error('Could not start live connectivity verification suite:', error.message);
    process.exitCode = 1;
});
child.on('close', (code) => {
    process.exitCode = code ?? 1;
});
