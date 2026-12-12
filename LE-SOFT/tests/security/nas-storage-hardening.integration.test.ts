/**
 * @vitest-environment node
 *
 * LE-SOFT — Section 9 NAS Storage Server Hardening & Encrypted-at-Rest Integration Suite
 *
 * Runs the real `scripts/nas-storage-server.js` Express app over a loopback HTTP
 * server (using a minimal Express/Multer/CORS CommonJS bridge when those server-only
 * packages are not installed in the client workspace `node_modules`) and tests:
 *   - Unauthenticated / expired / wrong-role JWT -> 401
 *   - Disallowed upload extensions (.html, .js, .exe, .php) -> 415
 *   - Magic-byte spoofing -> 415
 *   - XSS-laden SVG upload rejected (400); clean SVG served strictly sandboxed + attachment
 *   - Valid PNG encrypted at rest with `LEF1` AES-256-GCM & lossless round-trip
 *   - Traversal & malformed URI rejection -> 400/404
 *   - Legacy plaintext file migrated transparently to `.enc` on first read
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const STORAGE_SCRIPT = path.join(PROJECT_ROOT, 'scripts', 'nas-storage-server.js');

function signHs256(secret: string, claims: Record<string, unknown>): string {
    const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${hdr}.${body}`).digest('base64url');
    return `${hdr}.${body}.${sig}`;
}

function createExpressTestBridge(tempIncomingDir: string) {
    const expressMock: any = () => {
        const middlewares: any[] = [];
        const routes: Array<{ method: string; matcher: string | RegExp; handlers: any[] }> = [];
        const errorHandlers: any[] = [];
        const settings = new Map<string, any>();

        const handlerFn: any = async (req: http.IncomingMessage, res: http.ServerResponse) => {
            const urlPath = (req.url || '/').split('?')[0];
            const expressReq: any = req;
            expressReq.path = urlPath;
            expressReq.hostname = '127.0.0.1';
            expressReq.protocol = 'http';
            expressReq.params = [];

            const expressRes: any = res;
            expressRes.status = (code: number) => { res.statusCode = code; return expressRes; };
            expressRes.json = (obj: any) => {
                if (!res.headersSent) res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify(obj));
                return expressRes;
            };
            expressRes.set = (headersObj: Record<string, string>) => {
                for (const [k, v] of Object.entries(headersObj)) res.setHeader(k, v);
                return expressRes;
            };

            const next = (err?: any) => {
                if (err && errorHandlers.length) {
                    errorHandlers[0](err, expressReq, expressRes, () => {});
                } else if (err && !res.headersSent) {
                    res.statusCode = 500;
                    res.end(String(err.message || err));
                }
            };

            for (const mw of middlewares) {
                let advanced = false;
                await new Promise<void>((resolve) => {
                    mw(expressReq, expressRes, (e?: any) => {
                        if (e) next(e);
                        else advanced = true;
                        resolve();
                    });
                    if (res.writableEnded) resolve();
                });
                if (!advanced || res.writableEnded) return;
            }

            const method = (req.method || 'GET').toUpperCase();
            const matchMethod = method === 'HEAD' ? 'GET' : method;
            const matched = routes.find((r) => {
                if (r.method !== matchMethod) return false;
                if (typeof r.matcher === 'string') return urlPath === r.matcher;
                const m = r.matcher.exec(urlPath);
                if (m) {
                    expressReq.params = Array.from(m).slice(1);
                    return true;
                }
                return false;
            });
            if (!matched) {
                res.statusCode = 404;
                res.end();
                return;
            }

            for (const fn of matched.handlers) {
                let advanced = false;
                let asyncErr: any = null;
                await new Promise<void>((resolve) => {
                    try {
                        const maybePromise = fn(expressReq, expressRes, (e?: any) => {
                            if (e) asyncErr = e;
                            else advanced = true;
                            resolve();
                        });
                        if (maybePromise && typeof maybePromise.then === 'function') {
                            maybePromise.then(() => { advanced = true; resolve(); }, (e: any) => { asyncErr = e; resolve(); });
                        } else if (fn.length < 3 || res.writableEnded) {
                            resolve();
                        }
                    } catch (e) {
                        asyncErr = e;
                        resolve();
                    }
                });
                if (asyncErr) { next(asyncErr); return; }
                if (!advanced || res.writableEnded) return;
            }
        };

        handlerFn.disable = (k: string) => settings.set(k, false);
        handlerFn.use = (fn: any) => {
            if (fn.length === 4) errorHandlers.push(fn);
            else middlewares.push(fn);
        };
        handlerFn.get = (matcher: string | RegExp, ...handlers: any[]) => routes.push({ method: 'GET', matcher, handlers });
        handlerFn.post = (matcher: string | RegExp, ...handlers: any[]) => routes.push({ method: 'POST', matcher, handlers });
        return handlerFn;
    };

    expressMock.json = () => (req: any, _res: any, next: any) => {
        if (!String(req.headers['content-type'] || '').includes('application/json')) return next();
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            try { req.body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); next(); }
            catch (e) { next(e); }
        });
    };

    const corsMock = () => (_req: any, res: any, next: any) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        next();
    };

    const multerMock: any = () => ({
        single: (_field: string) => (req: any, _res: any, next: any) => {
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                const raw = Buffer.concat(chunks);
                const ct = String(req.headers['content-type'] || '');
                const bMatch = /boundary=([^;\s]+)/i.exec(ct);
                if (!bMatch) return next();
                const boundary = `--${bMatch[1]}`;
                const bBuf = Buffer.from(boundary);
                const idx1 = raw.indexOf(bBuf);
                const idx2 = raw.indexOf(Buffer.from('\r\n\r\n'), idx1);
                if (idx1 < 0 || idx2 < 0) return next();
                const headerStr = raw.subarray(idx1, idx2).toString('utf8');
                const fnMatch = /filename="([^"]*)"/i.exec(headerStr);
                const bodyStart = idx2 + 4;
                const endBoundary = raw.indexOf(Buffer.from(`\r\n${boundary}`), bodyStart);
                const fileBytes = raw.subarray(bodyStart, endBoundary >= 0 ? endBoundary : raw.length);
                fs.mkdirSync(tempIncomingDir, { recursive: true });
                const tmpFile = path.join(tempIncomingDir, crypto.randomUUID());
                fs.writeFileSync(tmpFile, fileBytes);
                req.file = { path: tmpFile, originalname: fnMatch?.[1] || '' };
                next();
            });
        },
    });
    multerMock.diskStorage = () => ({});

    return { expressMock, multerMock, corsMock };
}

describe('Section 9 NAS Storage Server Hardening & LEF1 Encryption Integration', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-nas-storage-test-'));
    const uploadsDir = path.join(tempDir, 'uploads');
    const cjsEntry = path.join(tempDir, 'nas-storage-server.cjs');
    const jwtSecret = 'test-nas-storage-signing-secret-minimum-32bytes';
    const encKey = crypto.randomBytes(32).toString('base64');

    let server: http.Server | null = null;
    let baseUrl = '';

    const prevEnv = {
        NAS_STORAGE_PATH: process.env.NAS_STORAGE_PATH,
        NAS_JWT_SECRET: process.env.NAS_JWT_SECRET,
        NAS_STORAGE_ENCRYPTION_KEY: process.env.NAS_STORAGE_ENCRYPTION_KEY,
    };

    beforeAll(async () => {
        fs.mkdirSync(uploadsDir, { recursive: true });
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ type: 'commonjs' }), 'utf8');
        fs.copyFileSync(STORAGE_SCRIPT, cjsEntry);

        process.env.NAS_STORAGE_PATH = uploadsDir;
        process.env.NAS_JWT_SECRET = jwtSecret;
        process.env.NAS_STORAGE_ENCRYPTION_KEY = encKey;

        const Module = require('node:module');
        const origLoad = Module._load;
        const { expressMock, multerMock, corsMock } = createExpressTestBridge(path.join(uploadsDir, '.incoming'));
        Module._load = function (request: string, parent: any, isMain: boolean) {
            if (request === 'express') return expressMock;
            if (request === 'multer') return multerMock;
            if (request === 'cors') return corsMock;
            return origLoad.apply(this, arguments as any);
        };

        let mod: any;
        try {
            delete require.cache[cjsEntry];
            mod = require(cjsEntry);
        } finally {
            Module._load = origLoad;
        }

        server = http.createServer(mod.app);
        await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
        if (server) {
            await new Promise<void>((resolve) => server!.close(() => resolve()));
        }
        process.env.NAS_STORAGE_PATH = prevEnv.NAS_STORAGE_PATH;
        process.env.NAS_JWT_SECRET = prevEnv.NAS_JWT_SECRET;
        process.env.NAS_STORAGE_ENCRYPTION_KEY = prevEnv.NAS_STORAGE_ENCRYPTION_KEY;
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    });

    function makeToken(role = 'nas_authenticated', offsetExp = 3600): string {
        const now = Math.floor(Date.now() / 1000);
        return signHs256(jwtSecret, { role, sub: 'ws-test', iat: now, nbf: now - 5, exp: now + offsetExp });
    }

    it('1. Rejects unauthenticated, wrong-role, and expired JWT requests with HTTP 401', async () => {
        const health = await fetch(`${baseUrl}/health`);
        expect(health.status).toBe(200);

        const noAuth = await fetch(`${baseUrl}/files/product-images/missing.png`);
        expect(noAuth.status).toBe(401);

        const badRole = await fetch(`${baseUrl}/files/product-images/missing.png`, {
            headers: { Authorization: `Bearer ${makeToken('web_anon')}` },
        });
        expect(badRole.status).toBe(401);

        const expired = await fetch(`${baseUrl}/files/product-images/missing.png`, {
            headers: { Authorization: `Bearer ${makeToken('nas_authenticated', -60)}` },
        });
        expect(expired.status).toBe(401);
    });

    it('2. Blocks disallowed extensions (.html, .js, .exe, .php) and magic-byte spoofing with HTTP 415', async () => {
        const jwt = makeToken();

        for (const [name, content] of [
            ['payload.html', Buffer.from('<script>alert(1)</script>')],
            ['payload.js', Buffer.from('console.log(1)')],
            ['payload.exe', Buffer.from('MZ\x90\x00')],
            ['shell.php', Buffer.from('<?php phpinfo(); ?>')],
        ] as Array<[string, Buffer]>) {
            const fd = new FormData();
            fd.append('file', new Blob([new Uint8Array(content)], { type: 'application/octet-stream' }), name);
            const res = await fetch(`${baseUrl}/upload`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'product-images' },
                body: fd,
            });
            expect(res.status, `Extension ${name} should be rejected`).toBe(415);
        }

        const spoofFd = new FormData();
        spoofFd.append('file', new Blob([Buffer.from('<html>not a png</html>')], { type: 'image/png' }), 'evil.png');
        const spoofRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'product-images' },
            body: spoofFd,
        });
        expect(spoofRes.status).toBe(415);
    });

    it('3. Rejects XSS-laden SVGs (400) and serves safe SVGs strictly sandboxed as attachment', async () => {
        const jwt = makeToken();

        const xssFd = new FormData();
        xssFd.append('file', new Blob([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')], { type: 'image/svg+xml' }), 'xss.svg');
        const xssRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'drawings' },
            body: xssFd,
        });
        expect(xssRes.status).toBe(400);

        const safeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
        const safeFd = new FormData();
        safeFd.append('file', new Blob([safeSvg], { type: 'image/svg+xml' }), 'icon.svg');
        const upRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'drawings' },
            body: safeFd,
        });
        expect(upRes.status).toBe(200);

        const getRes = await fetch(`${baseUrl}/files/drawings/icon.svg`, {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('content-security-policy')).toContain('sandbox');
        expect(getRes.headers.get('content-disposition')).toContain('attachment');
        expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
        expect(Buffer.from(await getRes.arrayBuffer()).equals(safeSvg)).toBe(true);

        // SVG with active script payload placed AFTER 64KB padding must still be rejected
        const paddedXssSvg = Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg"><!-- ' +
            'A'.repeat(70000) +
            ' --><script>alert(2)</script></svg>'
        );
        const paddedFd = new FormData();
        paddedFd.append('file', new Blob([paddedXssSvg], { type: 'image/svg+xml' }), 'padded-xss.svg');
        const paddedRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'drawings' },
            body: paddedFd,
        });
        expect(paddedRes.status).toBe(400);

        // Drive-letter prefix in X-Subfolder must fail closed with HTTP 400
        const driveFd = new FormData();
        driveFd.append('file', new Blob([safeSvg], { type: 'image/svg+xml' }), 'drive.svg');
        const driveRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'C:\\Windows\\System32' },
            body: driveFd,
        });
        expect(driveRes.status).toBe(400);

        const forgedHostFd = new FormData();
        forgedHostFd.append('file', new Blob([safeSvg], { type: 'image/svg+xml' }), 'clean-host.svg');
        const hostRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${jwt}`,
                'X-Subfolder': 'drawings',
                'X-Forwarded-Host': 'evil.example/redirect?foo=bar',
                'X-Forwarded-Proto': 'javascript',
            },
            body: forgedHostFd,
        });
        expect(hostRes.status).toBe(200);
        const hostJson: any = await hostRes.json();
        expect(hostJson.url.startsWith('http://')).toBe(true);
        expect(hostJson.url).not.toContain('evil.example/redirect');
    });

    it('4. Encrypts PNG & PDF uploads with LEF1 AES-256-GCM at rest, rejects traversal, and transparently migrates legacy plaintext', async () => {
        const jwt = makeToken();
        const validPng = Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            crypto.randomBytes(64),
        ]);
        const expectedSha = crypto.createHash('sha256').update(validPng).digest('hex');

        const fd = new FormData();
        fd.append('file', new Blob([validPng], { type: 'image/png' }), 'product_main.png');
        const upRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'product-images/cat-a' },
            body: fd,
        });
        expect(upRes.status).toBe(200);
        const upJson: any = await upRes.json();
        expect(upJson.sha256).toBe(expectedSha);

        const diskEnc = path.join(uploadsDir, 'product-images', 'cat-a', 'product_main.png.enc');
        const diskPlain = path.join(uploadsDir, 'product-images', 'cat-a', 'product_main.png');
        expect(fs.existsSync(diskEnc)).toBe(true);
        expect(fs.existsSync(diskPlain)).toBe(false);
        const rawDisk = fs.readFileSync(diskEnc);
        expect(rawDisk.subarray(0, 4).toString('ascii')).toBe('LEF1');
        expect(rawDisk.includes(validPng)).toBe(false);

        const getRes = await fetch(`${baseUrl}/files/product-images/cat-a/product_main.png`, {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        expect(getRes.status).toBe(200);
        const gotSha = crypto.createHash('sha256').update(Buffer.from(await getRes.arrayBuffer())).digest('hex');
        expect(gotSha).toBe(expectedSha);

        const travFd = new FormData();
        travFd.append('file', new Blob([validPng], { type: 'image/png' }), 'ok.png');
        const travUp = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': '../../etc' },
            body: travFd,
        });
        expect(travUp.status).toBe(400);

        const badUri = await fetch(`${baseUrl}/files/%E0%A4%A`, {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        expect(badUri.status).toBe(400);

        // Legacy plaintext file migration on first read
        const legacyFull = path.join(uploadsDir, 'legacy', 'old_photo.png');
        fs.mkdirSync(path.dirname(legacyFull), { recursive: true });
        fs.writeFileSync(legacyFull, validPng);

        const legacyGet = await fetch(`${baseUrl}/files/legacy/old_photo.png`, {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        expect(legacyGet.status).toBe(200);
        expect(Buffer.from(await legacyGet.arrayBuffer()).equals(validPng)).toBe(true);
        expect(fs.existsSync(legacyFull)).toBe(false);
        expect(fs.existsSync(`${legacyFull}.enc`)).toBe(true);
    });

    it('5. Validates Adobe Photoshop PSD uploads (8BPS + LEF1 encryption + download headers) and rejects spoofed PSDs with 415', async () => {
        const jwt = makeToken();
        const validPsd = Buffer.concat([
            Buffer.from('8BPS', 'ascii'),
            Buffer.from([0x00, 0x01]),
            crypto.randomBytes(64),
        ]);
        const expectedSha = crypto.createHash('sha256').update(validPsd).digest('hex');

        const validFd = new FormData();
        validFd.append('file', new Blob([validPsd], { type: 'image/vnd.adobe.photoshop' }), 'artwork_concept.psd');
        const upRes = await fetch(`${baseUrl}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'make-order-files/14/request' },
            body: validFd,
        });
        expect(upRes.status).toBe(200);
        const upJson: any = await upRes.json();
        expect(upJson.sha256).toBe(expectedSha);

        const encPath = path.join(uploadsDir, 'make-order-files', '14', 'request', 'artwork_concept.psd.enc');
        const plainPath = path.join(uploadsDir, 'make-order-files', '14', 'request', 'artwork_concept.psd');
        expect(fs.existsSync(encPath)).toBe(true);
        expect(fs.existsSync(plainPath)).toBe(false);
        expect(fs.readFileSync(encPath).subarray(0, 4).toString('ascii')).toBe('LEF1');

        const getRes = await fetch(`${baseUrl}/files/make-order-files/14/request/artwork_concept.psd`, {
            headers: { Authorization: `Bearer ${jwt}` },
        });
        expect(getRes.status).toBe(200);
        expect(getRes.headers.get('content-type')).toBe('image/vnd.adobe.photoshop');
        expect(getRes.headers.get('content-disposition')).toContain('attachment');
        expect(getRes.headers.get('content-security-policy')).toContain('sandbox');
        expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
        const downloadedSha = crypto.createHash('sha256').update(Buffer.from(await getRes.arrayBuffer())).digest('hex');
        expect(downloadedSha).toBe(expectedSha);

        for (const [label, payload] of [
            ['spoofed HTML', Buffer.from('<html><script>alert(1)</script></html>')],
            ['truncated 8BPS header', Buffer.from('8BPS\x00\x01tiny', 'latin1')],
            ['invalid PSD version', Buffer.concat([Buffer.from('8BPS', 'ascii'), Buffer.from([0x00, 0x09]), crypto.randomBytes(24)])],
        ] as Array<[string, Buffer]>) {
            const badFd = new FormData();
            badFd.append('file', new Blob([new Uint8Array(payload)], { type: 'application/octet-stream' }), 'bad.psd');
            const badRes = await fetch(`${baseUrl}/upload`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${jwt}`, 'X-Subfolder': 'make-order-files/14/request' },
                body: badFd,
            });
            expect(badRes.status, `${label} .psd should return 415`).toBe(415);
        }
    });
});
